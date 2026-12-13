-- Posting queue: weekly posting times per connected account, and
-- "add to queue", which schedules a post for the next open time.
--
-- A posting time is a weekday and a clock time in the workspace's time zone.
-- A queued post is an ordinary scheduled post: `queue_post` works out the
-- time and schedules it in one step, so two posts can never take the same
-- time, and everything else (editing, the calendar, the worker) is unchanged.

-- ---------------------------------------------------------------- time zone

-- Null until the creator's browser tells us; posting times then count as UTC.
alter table public.workspaces add column time_zone text;
grant update (time_zone) on public.workspaces to authenticated;

create function private.guard_workspace_time_zone() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Only UTC or a place name ("America/New_York"). Abbreviations and fixed
  -- offsets ("EST", "Etc/GMT+5") are refused: they ignore daylight saving, so
  -- times would drift twice a year.
  if new.time_zone is not null and new.time_zone <> 'UTC' and (
       new.time_zone !~ '^[A-Z][A-Za-z_]+/' or new.time_zone ~ '^Etc/'
       or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.time_zone)
     ) then
    raise exception 'unknown_time_zone' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_workspace_time_zone() from public;

create trigger workspaces_time_zone_guard before insert or update of time_zone on public.workspaces
  for each row execute function private.guard_workspace_time_zone();

-- ---------------------------------------------------------------- posting times

create table public.posting_slots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connection_id uuid not null references public.social_connections (id) on delete cascade,
  -- 0 is Sunday, 6 is Saturday.
  weekday smallint not null check (weekday between 0 and 6),
  -- Clock time in the workspace's time zone, to the minute.
  local_time time not null check (extract(second from local_time) = 0),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (connection_id, weekday, local_time)
);
create index posting_slots_workspace_id_idx on public.posting_slots (workspace_id);
create index posting_slots_created_by_idx on public.posting_slots (created_by);

-- Clients name an account, a weekday and a time; the workspace is the account's.
create function private.guard_posting_slots() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
begin
  -- Locking the account makes the count below exact when two adds race.
  select c.workspace_id into ws from public.social_connections c where c.id = new.connection_id for update;
  if ws is null then
    raise exception 'that account is not connected' using errcode = 'P0001';
  end if;
  new.workspace_id := ws;
  if private.is_client_role() then
    new.created_by := (select auth.uid());
  end if;
  if (select count(*) from public.posting_slots s where s.connection_id = new.connection_id) >= 70 then
    raise exception 'too_many_slots' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_posting_slots() from public;

create trigger posting_slots_guard before insert on public.posting_slots
  for each row execute function private.guard_posting_slots();

revoke all on public.posting_slots from anon, authenticated;
grant select, insert (connection_id, weekday, local_time), delete on public.posting_slots to authenticated;
grant all on public.posting_slots to service_role;

alter table public.posting_slots enable row level security;

create policy "posting slots: members read" on public.posting_slots
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "posting slots: members create" on public.posting_slots
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "posting slots: members delete" on public.posting_slots
  for delete to authenticated using (private.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------- add to queue

-- Schedules a draft for the next open posting time of its accounts and
-- returns that time. The post goes out to all of its accounts at once, at the
-- earliest upcoming posting time of any of them that none of them already
-- has a scheduled post at. Adds in one workspace wait for each other, so a
-- time is never given out twice.
create function public.queue_post(p_post_id uuid) returns timestamptz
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
  if ws is null or not private.is_workspace_member(ws) then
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

revoke all on function public.queue_post(uuid) from public, anon;
grant execute on function public.queue_post(uuid) to authenticated, service_role;
