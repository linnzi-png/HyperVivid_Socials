-- Analysis: the newest posts on each connected account, with their numbers.
--
-- These are the account's own posts as the network lists them, whether or not
-- Amplivid published them, so a creator sees how everything did, not only what
-- went out through us. The app reads them from the network with the account's
-- tokens (service role) and members only ever read.

create table public.network_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connection_id uuid not null references public.social_connections (id) on delete cascade,
  network public.social_network not null,
  -- The network's own id for the post.
  remote_id text not null check (char_length(remote_id) between 1 and 200),
  title text check (title is null or char_length(title) <= 500),
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 2000)),
  thumbnail_url text check (thumbnail_url is null or (thumbnail_url ~ '^https://' and char_length(thumbnail_url) <= 2000)),
  published_at timestamptz,
  -- Null when the network does not report that number (for example, likes the creator hid).
  views bigint check (views is null or views >= 0),
  likes bigint check (likes is null or likes >= 0),
  comments bigint check (comments is null or comments >= 0),
  shares bigint check (shares is null or shares >= 0),
  fetched_at timestamptz not null default now(),
  unique (connection_id, remote_id)
);
create index network_posts_workspace_id_idx on public.network_posts (workspace_id);

-- One row per account: its follower count, and how the last read went.
create table public.connection_stats (
  connection_id uuid primary key references public.social_connections (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  followers bigint check (followers is null or followers >= 0),
  -- When the numbers were last read successfully; null until the first time.
  synced_at timestamptz,
  -- When a read was last tried, so the app does not ask the network too often.
  attempted_at timestamptz not null default now(),
  -- Why the last try failed, in words for the creator; null when it worked.
  error text check (error is null or char_length(error) <= 500)
);
create index connection_stats_workspace_id_idx on public.connection_stats (workspace_id);

revoke all on public.network_posts, public.connection_stats from anon, authenticated;
grant select on public.network_posts, public.connection_stats to authenticated;
grant all on public.network_posts, public.connection_stats to service_role;

alter table public.network_posts enable row level security;
alter table public.connection_stats enable row level security;

create policy "network posts: members read" on public.network_posts
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "connection stats: members read" on public.connection_stats
  for select to authenticated using (private.is_workspace_member(workspace_id));
