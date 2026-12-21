-- Feeds to posts: a creator points Amplivid at their blog or changelog feed
-- (RSS or Atom). Each new entry becomes a draft for each of the accounts they
-- picked, or takes the next open posting time. Entries that were already in
-- the feed when it was added are remembered and never posted.

-- ---------------------------------------------------------------- feeds

create table public.content_feeds (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null check (char_length(url) between 12 and 500 and url ~ '^https://[^[:space:]]+$'),
  title text check (char_length(title) <= 200),
  -- 'draft': every new entry waits as a draft. 'queue': text posts take the
  -- next open posting time; networks that need a picture or video still wait.
  mode text not null default 'draft' check (mode in ('draft', 'queue')),
  tone text not null default 'friendly' check (char_length(tone) between 1 and 30),
  connection_ids uuid[] not null check (cardinality(connection_ids) between 1 and 20),
  campaign_id uuid,
  enabled boolean not null default true,
  -- False until the entries already in the feed are remembered. Only the
  -- server sets it, so a feed can never post its backlog.
  primed boolean not null default false,
  last_checked_at timestamptz,
  last_error text check (char_length(last_error) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, url),
  constraint content_feeds_campaign_fkey foreign key (campaign_id, workspace_id)
    references public.campaigns (id, workspace_id) on delete set null (campaign_id)
);
create index content_feeds_created_by_idx on public.content_feeds (created_by);
create index content_feeds_campaign_id_idx on public.content_feeds (campaign_id) where campaign_id is not null;
create index content_feeds_due_idx on public.content_feeds (last_checked_at nulls first) where enabled;

-- Clients name a feed and accounts; the creator is the caller, every account
-- must belong to the feed's workspace, and a workspace keeps at most 5 feeds.
create function private.guard_content_feeds() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'a feed cannot move between workspaces' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if private.is_client_role() then
      new.created_by := (select auth.uid());
      new.last_checked_at := null;
      new.last_error := null;
    end if;
    -- Locking the workspace makes the count exact when two adds race.
    perform 1 from public.workspaces w where w.id = new.workspace_id for update;
    if (select count(*) from public.content_feeds f where f.workspace_id = new.workspace_id) >= 5 then
      raise exception 'too_many_feeds' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'INSERT' or new.connection_ids is distinct from old.connection_ids then
    if exists (
      select 1 from unnest(new.connection_ids) as picked(id)
      where not exists (
        select 1 from public.social_connections c
        where c.id = picked.id and c.workspace_id = new.workspace_id
      )
    ) then
      raise exception 'that account is not connected to this workspace' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_content_feeds() from public;

create trigger content_feeds_guard before insert or update on public.content_feeds
  for each row execute function private.guard_content_feeds();

-- ---------------------------------------------------------------- entries

-- One row per feed entry Amplivid has seen. The unique key is what makes an
-- entry turn into posts at most once, however many checks run at once.
create table public.feed_items (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid not null references public.content_feeds (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  guid text not null check (char_length(guid) between 1 and 600),
  title text check (char_length(title) <= 300),
  link text check (char_length(link) <= 600),
  published_at timestamptz,
  -- seen: already in the feed when it was added. working: posts are being
  -- written. drafted: posts exist. failed: no post could be made.
  status text not null default 'seen' check (status in ('seen', 'working', 'drafted', 'failed')),
  post_ids uuid[] not null default '{}',
  error text check (char_length(error) <= 300),
  created_at timestamptz not null default now(),
  unique (feed_id, guid)
);
create index feed_items_workspace_id_idx on public.feed_items (workspace_id);
create index feed_items_recent_idx on public.feed_items (feed_id, created_at desc) where status <> 'seen';

-- ---------------------------------------------------------------- privileges

revoke all on public.content_feeds, public.feed_items from anon, authenticated;
grant select, insert (workspace_id, url, title, mode, tone, connection_ids, campaign_id),
  update (mode, tone, connection_ids, campaign_id, enabled), delete
  on public.content_feeds to authenticated;
grant select on public.feed_items to authenticated;
grant all on public.content_feeds, public.feed_items to service_role;

alter table public.content_feeds enable row level security;
alter table public.feed_items enable row level security;

create policy "feeds: members read" on public.content_feeds
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "feeds: members create" on public.content_feeds
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "feeds: members update" on public.content_feeds
  for update to authenticated
  using (private.is_workspace_member(workspace_id)) with check (private.is_workspace_member(workspace_id));
create policy "feeds: members delete" on public.content_feeds
  for delete to authenticated using (private.is_workspace_member(workspace_id));
create policy "feed items: members read" on public.feed_items
  for select to authenticated using (private.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------- server-side helpers

-- The feed checker runs on the server with no signed-in person, so the two
-- functions below let the server (and only the server) skip the membership
-- check. For signed-in people nothing changes.

create or replace function public.record_ai_request(p_workspace_id uuid, p_kind text, p_daily_limit int)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  counted int;
begin
  if private.is_client_role() and not private.is_workspace_member(p_workspace_id) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  if p_daily_limit is null or p_daily_limit < 1 then
    return false;
  end if;
  insert into public.ai_usage as u (workspace_id, day, kind, requests)
  values (p_workspace_id, (now() at time zone 'utc')::date, p_kind, 1)
  on conflict (workspace_id, day, kind) do update set requests = u.requests + 1
    where u.requests < p_daily_limit
  returning u.requests into counted;
  return counted is not null;
end;
$$;

create or replace function public.queue_post(p_post_id uuid) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
  post_status public.post_status;
  zone text;
  conns uuid[];
  slot timestamptz;
begin
  select p.workspace_id, p.status into ws, post_status
  from public.posts p where p.id = p_post_id for update;
  if ws is null or (private.is_client_role() and not private.is_workspace_member(ws)) then
    raise exception 'post_not_found' using errcode = 'P0002';
  end if;
  if post_status <> 'draft' then
    raise exception 'post_not_draft' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('queue:' || ws::text, 0));

  select coalesce(array_agg(t.connection_id), '{}') into conns
  from public.post_targets t where t.post_id = p_post_id and t.connection_id is not null;
  if not exists (select 1 from public.posting_slots s where s.connection_id = any (conns)) then
    raise exception 'no_posting_times' using errcode = 'P0001';
  end if;

  select coalesce(w.time_zone, 'UTC') into zone from public.workspaces w where w.id = ws;

  -- Every posting time of these accounts over the next year, soonest first.
  -- A clock time that a daylight-saving change skips lands an hour later.
  select c.at into slot
  from (
    select distinct ((d.day::date + s.local_time) at time zone zone) as at
    from pg_catalog.generate_series(
           (now() at time zone zone)::date::timestamp,
           (now() at time zone zone)::date::timestamp + interval '370 days',
           interval '1 day') as d(day)
    join public.posting_slots s
      on s.connection_id = any (conns) and s.weekday = extract(dow from d.day)::int
  ) c
  where c.at > now() + interval '1 minute'
    and not exists (
      select 1
      from public.posts p
      join public.post_targets t on t.post_id = p.id
      where p.workspace_id = ws and p.status = 'scheduled' and p.publish_at = c.at
        and t.connection_id = any (conns)
    )
  order by c.at
  limit 1;
  if slot is null then
    raise exception 'queue_full' using errcode = 'P0001';
  end if;

  update public.posts set status = 'scheduled', publish_at = slot where id = p_post_id;
  return slot;
end;
$$;
