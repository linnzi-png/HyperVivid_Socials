-- Posting: connected social accounts, posts, per-account publish targets,
-- media, and the claim functions the publish worker uses.
--
-- Who writes what:
-- - Creators (authenticated) write posts, choose targets and upload media,
--   through RLS. They can only move a post between draft, scheduled and
--   cancelled; a trigger mirrors that onto the post's targets.
-- - The server (service_role) stores connections and OAuth tokens, and the
--   publish worker moves targets through publishing -> processing ->
--   published | failed. Tokens are encrypted by the app before they reach
--   this database, and no client role can read the tokens table at all.

-- ---------------------------------------------------------------- types

create type public.connection_status as enum ('active', 'needs_reconnect');
create type public.post_status as enum ('draft', 'scheduled', 'cancelled');
create type public.post_format as enum ('text', 'link', 'image', 'carousel', 'video', 'short_video', 'story');
create type public.post_visibility as enum ('public', 'followers', 'private', 'unlisted');
create type public.target_status as enum (
  'draft', 'scheduled', 'publishing', 'processing', 'published', 'failed', 'cancelled'
);

-- ---------------------------------------------------------------- connections

create table public.social_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  network public.social_network not null,
  account_kind text not null check (account_kind in ('personal', 'channel', 'business', 'page', 'organization')),
  remote_id text not null check (char_length(remote_id) between 1 and 200),
  display_name text not null default '' check (char_length(display_name) <= 200),
  handle text check (handle is null or char_length(handle) <= 200),
  avatar_url text check (avatar_url is null or avatar_url ~ '^https://'),
  status public.connection_status not null default 'active',
  scopes text[] not null default '{}',
  connected_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, network, remote_id)
);
create index social_connections_connected_by_idx on public.social_connections (connected_by);

-- Encrypted by the app (AES-256-GCM) before insert. Service role only.
create table public.social_connection_tokens (
  connection_id uuid primary key references public.social_connections (id) on delete cascade,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  refresh_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- posts

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  brand_id uuid references public.brands (id) on delete set null,
  caption text not null default '' check (char_length(caption) <= 70000),
  title text check (title is null or char_length(title) <= 300),
  format public.post_format not null default 'text',
  visibility public.post_visibility not null default 'public',
  status public.post_status not null default 'draft',
  publish_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint posts_scheduled_has_time check (status <> 'scheduled' or publish_at is not null)
);
create index posts_workspace_id_idx on public.posts (workspace_id, publish_at);
create index posts_brand_id_idx on public.posts (brand_id);
create index posts_created_by_idx on public.posts (created_by);

create table public.post_targets (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Null once the account is disconnected; the worker then fails the target.
  connection_id uuid references public.social_connections (id) on delete set null,
  network public.social_network not null,
  status public.target_status not null default 'draft',
  attempts smallint not null default 0,
  -- One per target, sent to the adapter so a retry never posts twice.
  idempotency_key uuid not null default gen_random_uuid() unique,
  error_code text,
  last_error text,
  remote_publish_id text,
  remote_post_id text,
  remote_url text,
  claimed_at timestamptz,
  -- Earliest time to try again (retry backoff) or to poll the network again.
  next_check_at timestamptz,
  processing_since timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (post_id, connection_id)
);
create index post_targets_workspace_id_idx on public.post_targets (workspace_id);
create index post_targets_connection_id_idx on public.post_targets (connection_id);
create index post_targets_due_idx on public.post_targets (status, next_check_at)
  where status in ('scheduled', 'publishing', 'processing');

create table public.post_media (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  storage_path text not null unique,
  kind text not null check (kind in ('image', 'video')),
  mime_type text not null check (char_length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes > 0),
  position smallint not null default 0 check (position between 0 and 34),
  width int,
  height int,
  duration_seconds numeric,
  alt_text text check (alt_text is null or char_length(alt_text) <= 1000),
  created_at timestamptz not null default now()
);
create index post_media_post_id_idx on public.post_media (post_id, position);
create index post_media_workspace_id_idx on public.post_media (workspace_id);

-- ---------------------------------------------------------------- triggers

create trigger social_connections_updated_at before update on public.social_connections
  for each row execute function private.set_updated_at();
create trigger social_connection_tokens_updated_at before update on public.social_connection_tokens
  for each row execute function private.set_updated_at();
create trigger posts_updated_at before update on public.posts
  for each row execute function private.set_updated_at();
create trigger post_targets_updated_at before update on public.post_targets
  for each row execute function private.set_updated_at();

-- True for the API's client roles; false for service_role and direct SQL.
-- Reads the role GUC that PostgREST sets with SET ROLE, which (unlike
-- current_user) still holds inside security definer functions.
create function private.is_client_role() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('role', true), '') in ('authenticated', 'anon');
$$;

create function private.try_uuid(value text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin
  return value::uuid;
exception when others then
  return null;
end;
$$;

-- Posts: creator is the caller; a post whose targets have gone out is frozen.
create function private.guard_posts() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if private.is_client_role() then
      new.created_by := (select auth.uid());
    end if;
    return new;
  end if;

  if new.workspace_id <> old.workspace_id then
    raise exception 'a post cannot move between workspaces' using errcode = 'P0001';
  end if;
  if private.is_client_role()
     and (new.caption, new.title, new.format, new.visibility, new.brand_id)
         is distinct from (old.caption, old.title, old.format, old.visibility, old.brand_id)
     and exists (
       select 1 from public.post_targets t
       where t.post_id = old.id and t.status in ('publishing', 'processing', 'published')
     ) then
    raise exception 'this post has already gone out; duplicate it to make changes' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger posts_guard before insert or update on public.posts
  for each row execute function private.guard_posts();

-- Mirror the post's status onto targets that have not gone out yet.
-- Rescheduling also re-arms failed targets with a fresh idempotency key.
create function private.sync_post_targets() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status is not distinct from old.status and new.publish_at is not distinct from old.publish_at then
    return new;
  end if;

  if new.status = 'scheduled' then
    update public.post_targets t
    set status = 'scheduled', attempts = 0, error_code = null, last_error = null,
        claimed_at = null, next_check_at = null, processing_since = null,
        idempotency_key = case when t.status = 'failed' then gen_random_uuid() else t.idempotency_key end
    where t.post_id = new.id and t.status in ('draft', 'scheduled', 'failed', 'cancelled');
  elsif new.status = 'draft' then
    update public.post_targets t set status = 'draft'
    where t.post_id = new.id and t.status in ('scheduled', 'cancelled');
  else
    update public.post_targets t set status = 'cancelled'
    where t.post_id = new.id and t.status in ('draft', 'scheduled');
  end if;
  return new;
end;
$$;

create trigger posts_sync_targets after update on public.posts
  for each row execute function private.sync_post_targets();

-- Targets: clients name a post and a connection; everything else is derived.
create function private.guard_post_targets() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p record;
  c record;
begin
  if tg_op = 'INSERT' then
    select workspace_id, status into p from public.posts where id = new.post_id;
    select workspace_id, network into c from public.social_connections where id = new.connection_id;
    if c.workspace_id is null or c.workspace_id <> p.workspace_id then
      raise exception 'that account is not connected to this workspace' using errcode = 'P0001';
    end if;
    new.workspace_id := p.workspace_id;
    new.network := c.network;
    new.status := case p.status when 'scheduled' then 'scheduled'::public.target_status
                                when 'cancelled' then 'cancelled'::public.target_status
                                else 'draft'::public.target_status end;
    if private.is_client_role() then
      new.attempts := 0;
      new.idempotency_key := gen_random_uuid();
      new.error_code := null; new.last_error := null;
      new.remote_publish_id := null; new.remote_post_id := null; new.remote_url := null;
      new.claimed_at := null; new.next_check_at := null; new.processing_since := null; new.published_at := null;
    end if;
    return new;
  end if;

  -- DELETE by a client: never while the worker is mid-publish.
  if private.is_client_role() and old.status in ('publishing', 'processing') then
    raise exception 'this post is being published right now' using errcode = 'P0001';
  end if;
  return old;
end;
$$;

create trigger post_targets_guard before insert or delete on public.post_targets
  for each row execute function private.guard_post_targets();

create function private.guard_post_media() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select workspace_id into new.workspace_id from public.posts where id = new.post_id;
  if new.storage_path not like new.workspace_id::text || '/%' then
    raise exception 'media must be stored under its workspace folder' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger post_media_guard before insert on public.post_media
  for each row execute function private.guard_post_media();

-- ---------------------------------------------------------------- worker functions

-- Claims due targets for publishing. Each row is claimed by exactly one
-- caller (skip locked), and moves scheduled -> publishing in the same step.
create function public.claim_due_targets(batch_size int default 10)
returns setof public.post_targets
language sql security definer set search_path = '' as $$
  update public.post_targets t
  set status = 'publishing', attempts = t.attempts + 1, claimed_at = now()
  where t.id in (
    select t2.id
    from public.post_targets t2
    join public.posts p on p.id = t2.post_id
    where t2.status = 'scheduled' and p.status = 'scheduled' and p.publish_at <= now()
      and coalesce(t2.next_check_at, now()) <= now()
    order by p.publish_at
    limit batch_size
    for update of t2 skip locked
  )
  returning t.*;
$$;

-- Claims targets the network is still processing, leasing each for 2 minutes.
create function public.claim_processing_targets(batch_size int default 20)
returns setof public.post_targets
language sql security definer set search_path = '' as $$
  update public.post_targets t
  set next_check_at = now() + interval '2 minutes', claimed_at = now()
  where t.id in (
    select t2.id from public.post_targets t2
    where t2.status = 'processing' and coalesce(t2.next_check_at, now()) <= now()
    order by t2.next_check_at nulls first
    limit batch_size
    for update skip locked
  )
  returning t.*;
$$;

-- A target stuck in publishing means a worker died mid-call. The network may
-- or may not have accepted the post, so it is never retried automatically:
-- it fails and the creator checks the network before rescheduling.
create function public.fail_stale_targets(stale_after interval default interval '15 minutes')
returns int
language sql security definer set search_path = '' as $$
  with stale as (
    update public.post_targets
    set status = 'failed', error_code = 'outcome_unknown',
        last_error = 'Publishing was interrupted. Check the network before trying again, so it does not post twice.'
    where status = 'publishing' and claimed_at < now() - stale_after
    returning 1
  )
  select count(*)::int from stale;
$$;

revoke all on function public.claim_due_targets(int), public.claim_processing_targets(int),
  public.fail_stale_targets(interval) from public, anon, authenticated;
grant execute on function public.claim_due_targets(int), public.claim_processing_targets(int),
  public.fail_stale_targets(interval) to service_role;

revoke all on function private.is_client_role(), private.try_uuid(text) from public;
grant execute on function private.is_client_role(), private.try_uuid(text) to authenticated, service_role;

-- ---------------------------------------------------------------- privileges

revoke all on public.social_connections, public.social_connection_tokens, public.posts,
  public.post_targets, public.post_media from anon, authenticated;

grant select on public.social_connections to authenticated;
grant select, insert (workspace_id, brand_id, caption, title, format, visibility, status, publish_at),
  update (brand_id, caption, title, format, visibility, status, publish_at), delete
  on public.posts to authenticated;
grant select, insert (post_id, connection_id), delete on public.post_targets to authenticated;
grant select, insert (post_id, storage_path, kind, mime_type, size_bytes, position, width, height, duration_seconds, alt_text),
  delete on public.post_media to authenticated;

grant all on public.social_connections, public.social_connection_tokens, public.posts,
  public.post_targets, public.post_media to service_role;

-- ---------------------------------------------------------------- RLS

alter table public.social_connections enable row level security;
alter table public.social_connection_tokens enable row level security;
alter table public.posts enable row level security;
alter table public.post_targets enable row level security;
alter table public.post_media enable row level security;

-- social_connection_tokens: no policies, so no client role can ever read it.

create policy "connections: members read" on public.social_connections
  for select to authenticated using (private.is_workspace_member(workspace_id));

create policy "posts: members read" on public.posts
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "posts: members create" on public.posts
  for insert to authenticated with check (private.is_workspace_member(workspace_id));
create policy "posts: members edit" on public.posts
  for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "posts: members delete unsent" on public.posts
  for delete to authenticated using (
    private.is_workspace_member(workspace_id)
    and not exists (
      select 1 from public.post_targets t
      where t.post_id = posts.id and t.status in ('publishing', 'processing')
    )
  );

create policy "targets: members read" on public.post_targets
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "targets: members add" on public.post_targets
  for insert to authenticated with check (
    exists (select 1 from public.posts p where p.id = post_id and private.is_workspace_member(p.workspace_id))
  );
create policy "targets: members remove" on public.post_targets
  for delete to authenticated using (private.is_workspace_member(workspace_id));

create policy "media: members read" on public.post_media
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "media: members add" on public.post_media
  for insert to authenticated with check (
    exists (select 1 from public.posts p where p.id = post_id and private.is_workspace_member(p.workspace_id))
  );
create policy "media: members remove" on public.post_media
  for delete to authenticated using (private.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------- storage

-- Private bucket; files live under <workspace_id>/... and the worker hands
-- networks short-lived signed URLs. 50 MB is the Supabase Free plan's cap.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-media', 'post-media', false, 52428800,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'video/webm']
)
on conflict (id) do nothing;

create policy "post-media: members read" on storage.objects
  for select to authenticated using (
    bucket_id = 'post-media'
    and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1]))
  );
create policy "post-media: members upload" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'post-media'
    and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1]))
  );
create policy "post-media: members delete" on storage.objects
  for delete to authenticated using (
    bucket_id = 'post-media'
    and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1]))
  );
