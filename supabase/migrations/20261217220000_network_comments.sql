-- Analysis: what people say in the comments on a connected account's posts.
--
-- Only the words, the post they were left on and the like count are kept. Who
-- wrote a comment is never stored: the page is about what is being said, and
-- the less we hold about other people the better. Rows are replaced on every
-- read, so a comment deleted on the network goes from here too.

create table public.network_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connection_id uuid not null references public.social_connections (id) on delete cascade,
  network public.social_network not null,
  -- The network's own id for the comment.
  remote_id text not null check (char_length(remote_id) between 1 and 200),
  -- The network's id for the post it was left on, when the network says.
  post_remote_id text check (post_remote_id is null or char_length(post_remote_id) between 1 and 200),
  body text not null check (char_length(body) between 1 and 10000),
  likes bigint check (likes is null or likes >= 0),
  published_at timestamptz,
  fetched_at timestamptz not null default now(),
  unique (connection_id, remote_id)
);
create index network_comments_workspace_id_idx on public.network_comments (workspace_id);

alter table public.connection_stats
  -- When comments were last read successfully; null until the first time, or on a network without comments.
  add column comments_read_at timestamptz,
  -- The AI's short read of the comments: { overview, themes: [{ title, detail }], questions: [], ideas: [] }.
  add column comments_summary jsonb check (comments_summary is null or jsonb_typeof(comments_summary) = 'object'),
  add column comments_summarized_at timestamptz,
  -- Which set of comments the summary was written from, so the same set is not summarized twice.
  add column comments_summary_key text check (comments_summary_key is null or char_length(comments_summary_key) <= 100);

revoke all on public.network_comments from anon, authenticated;
grant select on public.network_comments to authenticated;
grant all on public.network_comments to service_role;

alter table public.network_comments enable row level security;

create policy "network comments: members read" on public.network_comments
  for select to authenticated using (private.is_workspace_member(workspace_id));
