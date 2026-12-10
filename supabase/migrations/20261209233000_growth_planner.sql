-- Growth Planner: campaigns on a calendar, content ideas, and a weekly
-- posting goal per workspace. Posts and ideas can belong to a campaign.
--
-- A post or an idea can only point at a campaign (and an idea at a post) in
-- its own workspace: the foreign keys include workspace_id, so the database
-- refuses a cross-workspace link whatever the client sends.

create type public.idea_status as enum ('open', 'used', 'dropped');

-- ---------------------------------------------------------------- weekly goal

alter table public.workspaces
  add column weekly_post_goal smallint not null default 3 check (weekly_post_goal between 1 and 50);
grant update (weekly_post_goal) on public.workspaces to authenticated;

-- ---------------------------------------------------------------- campaigns

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- What the creator wants out of it, in their words.
  goal text not null default '' check (char_length(goal) <= 500),
  starts_on date not null,
  ends_on date not null,
  color text check (color is null or color ~ '^#[0-9A-Fa-f]{6}$'),
  created_by uuid references auth.users (id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint campaigns_dates_in_order check (ends_on >= starts_on),
  unique (id, workspace_id)
);
create index campaigns_workspace_id_idx on public.campaigns (workspace_id, starts_on);
create index campaigns_created_by_idx on public.campaigns (created_by);

-- ---------------------------------------------------------------- posts in campaigns

alter table public.posts add constraint posts_id_workspace_key unique (id, workspace_id);
alter table public.posts add column campaign_id uuid;
alter table public.posts
  add constraint posts_campaign_fkey foreign key (campaign_id, workspace_id)
  references public.campaigns (id, workspace_id) on delete set null (campaign_id);
create index posts_campaign_id_idx on public.posts (campaign_id) where campaign_id is not null;
grant insert (campaign_id), update (campaign_id) on public.posts to authenticated;

-- ---------------------------------------------------------------- ideas

create table public.content_ideas (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  campaign_id uuid,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  notes text not null default '' check (char_length(notes) <= 5000),
  status public.idea_status not null default 'open',
  -- The post this idea became.
  post_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint content_ideas_campaign_fkey foreign key (campaign_id, workspace_id)
    references public.campaigns (id, workspace_id) on delete set null (campaign_id),
  constraint content_ideas_post_fkey foreign key (post_id, workspace_id)
    references public.posts (id, workspace_id) on delete set null (post_id)
);
create index content_ideas_workspace_id_idx on public.content_ideas (workspace_id, status, created_at desc);
create index content_ideas_campaign_id_idx on public.content_ideas (campaign_id) where campaign_id is not null;
create index content_ideas_post_id_idx on public.content_ideas (post_id) where post_id is not null;
create index content_ideas_created_by_idx on public.content_ideas (created_by);

-- ---------------------------------------------------------------- triggers

create trigger campaigns_updated_at before update on public.campaigns
  for each row execute function private.set_updated_at();
create trigger content_ideas_updated_at before update on public.content_ideas
  for each row execute function private.set_updated_at();

-- created_by is always the caller, and a row never moves between workspaces.
create function private.guard_planner_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if private.is_client_role() then
      new.created_by := (select auth.uid());
    end if;
    return new;
  end if;
  if new.workspace_id <> old.workspace_id then
    raise exception 'this cannot move between workspaces' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_planner_row() from public;

create trigger campaigns_guard before insert or update on public.campaigns
  for each row execute function private.guard_planner_row();
create trigger content_ideas_guard before insert or update on public.content_ideas
  for each row execute function private.guard_planner_row();

-- ---------------------------------------------------------------- privileges

revoke all on public.campaigns, public.content_ideas from anon, authenticated;
grant select, insert (workspace_id, name, goal, starts_on, ends_on, color),
  update (name, goal, starts_on, ends_on, color, archived_at), delete
  on public.campaigns to authenticated;
grant select, insert (workspace_id, campaign_id, title, notes),
  update (campaign_id, title, notes, status, post_id), delete
  on public.content_ideas to authenticated;
grant all on public.campaigns, public.content_ideas to service_role;

-- ---------------------------------------------------------------- RLS

alter table public.campaigns enable row level security;
alter table public.content_ideas enable row level security;

create policy "campaigns: members read" on public.campaigns
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "campaigns: members create" on public.campaigns
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "campaigns: members edit" on public.campaigns
  for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "campaigns: members delete" on public.campaigns
  for delete to authenticated using (private.is_workspace_member(workspace_id));

create policy "ideas: members read" on public.content_ideas
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "ideas: members create" on public.content_ideas
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "ideas: members edit" on public.content_ideas
  for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "ideas: members delete" on public.content_ideas
  for delete to authenticated using (private.is_workspace_member(workspace_id));
