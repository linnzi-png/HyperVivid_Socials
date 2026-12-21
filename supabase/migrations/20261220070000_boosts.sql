-- Boosts: "repost what's working".
--
-- A rule belongs to one connected account: when one of its posts reaches a
-- number of likes or comments, Amplivid either leaves a comment under it with
-- the creator's link, or posts it again. The creator chooses whether that
-- happens by itself or waits for their OK.
--
-- Members write rules. Only the server (service_role) writes what the rules
-- did, because acting needs the account's tokens.

create table public.boost_rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connection_id uuid not null references public.social_connections (id) on delete cascade,
  metric text not null check (metric in ('likes', 'comments')),
  threshold int not null check (threshold between 1 and 100000000),
  action text not null check (action in ('reply_link', 'repost')),
  -- For reply_link: the words and the link left under the post.
  message text not null default '' check (char_length(message) <= 500),
  link text check (link is null or (link ~ '^https://[^[:space:]]+$' and char_length(link) <= 500)),
  -- false: wait for the creator's OK. true: act as soon as the number is reached.
  automatic boolean not null default false,
  enabled boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint boost_rules_reply_has_link check (action <> 'reply_link' or link is not null)
);
create index boost_rules_workspace_id_idx on public.boost_rules (workspace_id);
create index boost_rules_connection_id_idx on public.boost_rules (connection_id);
create index boost_rules_created_by_idx on public.boost_rules (created_by);

-- Clients name an account; the workspace is the account's.
create function private.guard_boost_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
begin
  select c.workspace_id into ws from public.social_connections c where c.id = new.connection_id for update;
  if ws is null then
    raise exception 'that account is not connected' using errcode = 'P0001';
  end if;
  new.workspace_id := ws;
  if private.is_client_role() then
    new.created_by := (select auth.uid());
  end if;
  if (select count(*) from public.boost_rules r where r.connection_id = new.connection_id) >= 10 then
    raise exception 'too_many_rules' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_boost_rules() from public;

create trigger boost_rules_guard before insert on public.boost_rules
  for each row execute function private.guard_boost_rules();

-- One row per post a rule caught. (rule, post) is unique, so a rule acts on a post once.
create table public.boost_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  rule_id uuid not null references public.boost_rules (id) on delete cascade,
  connection_id uuid not null references public.social_connections (id) on delete cascade,
  -- The network's own id for the post, and what it looked like when it was caught.
  post_remote_id text not null check (char_length(post_remote_id) between 1 and 200),
  post_title text check (post_title is null or char_length(post_title) <= 500),
  post_url text check (post_url is null or (post_url ~ '^https://' and char_length(post_url) <= 2000)),
  metric_value bigint not null check (metric_value >= 0),
  -- waiting: needs the creator's OK. approved: to be done. working: being done now.
  -- failed and skipped are final unless the creator asks again.
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'working', 'done', 'failed', 'skipped')),
  -- Where the comment or the new post can be seen, when the network says.
  result_url text check (result_url is null or (result_url ~ '^https://' and char_length(result_url) <= 2000)),
  -- The post made by a repost.
  new_post_id uuid references public.posts (id) on delete set null,
  error text check (error is null or char_length(error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (rule_id, post_remote_id)
);
create index boost_actions_workspace_id_idx on public.boost_actions (workspace_id, created_at desc);
create index boost_actions_connection_id_idx on public.boost_actions (connection_id);
create index boost_actions_new_post_id_idx on public.boost_actions (new_post_id) where new_post_id is not null;
create index boost_actions_open_idx on public.boost_actions (status) where status in ('approved', 'working');

create trigger boost_actions_updated_at before update on public.boost_actions
  for each row execute function private.set_updated_at();

revoke all on public.boost_rules, public.boost_actions from anon, authenticated;
grant select, insert (connection_id, metric, threshold, action, message, link, automatic, enabled),
  update (enabled), delete on public.boost_rules to authenticated;
grant select on public.boost_actions to authenticated;
grant all on public.boost_rules, public.boost_actions to service_role;

alter table public.boost_rules enable row level security;
alter table public.boost_actions enable row level security;

create policy "boost rules: members read" on public.boost_rules
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "boost rules: members create" on public.boost_rules
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "boost rules: members switch" on public.boost_rules
  for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "boost rules: members delete" on public.boost_rules
  for delete to authenticated using (private.is_workspace_member(workspace_id));

create policy "boost actions: members read" on public.boost_actions
  for select to authenticated using (private.is_workspace_member(workspace_id));
