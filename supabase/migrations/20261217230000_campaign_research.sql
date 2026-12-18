-- Competitor research: for each campaign, public posts by other accounts on
-- the same subject, with their numbers, and what the AI made of them.
--
-- The app finds the posts through the network's own public search, using a
-- connected account's tokens (service role). Members only ever read.

-- One row per campaign: what to look for, and how the last look went.
create table public.campaign_research (
  campaign_id uuid primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- What the campaign is about, in the creator's words. The searches come from this.
  topic text not null check (char_length(btrim(topic)) between 3 and 200),
  -- The searches that were run last time.
  queries text[] not null default '{}' check (cardinality(queries) <= 5),
  -- When a look was last tried, so the app does not use the search quota too often.
  attempted_at timestamptz not null default now(),
  -- When a look last worked; null until the first time.
  researched_at timestamptz,
  -- Why the last try failed, in words for the creator; null when it worked.
  error text check (error is null or char_length(error) <= 500),
  -- What is working for these posts and post ideas built on it, written by the AI. Null when there is none.
  insights jsonb check (insights is null or jsonb_typeof(insights) = 'object'),
  constraint campaign_research_campaign_fkey foreign key (campaign_id, workspace_id)
    references public.campaigns (id, workspace_id) on delete cascade
);
create index campaign_research_workspace_id_idx on public.campaign_research (workspace_id);

create table public.competitor_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  campaign_id uuid not null,
  network public.social_network not null,
  -- The network's own id for the post.
  remote_id text not null check (char_length(remote_id) between 1 and 200),
  title text check (title is null or char_length(title) <= 500),
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 2000)),
  published_at timestamptz,
  views bigint check (views is null or views >= 0),
  likes bigint check (likes is null or likes >= 0),
  comments bigint check (comments is null or comments >= 0),
  -- The public account (channel) that posted it.
  author_remote_id text not null check (char_length(author_remote_id) between 1 and 200),
  author_name text check (author_name is null or char_length(author_name) <= 200),
  -- Null when the account hides its follower count.
  author_followers bigint check (author_followers is null or author_followers >= 0),
  fetched_at timestamptz not null default now(),
  unique (campaign_id, network, remote_id),
  constraint competitor_posts_campaign_fkey foreign key (campaign_id, workspace_id)
    references public.campaigns (id, workspace_id) on delete cascade
);
create index competitor_posts_workspace_id_idx on public.competitor_posts (workspace_id);
create index competitor_posts_fetched_at_idx on public.competitor_posts (fetched_at);

revoke all on public.campaign_research, public.competitor_posts from anon, authenticated;
grant select on public.campaign_research, public.competitor_posts to authenticated;
grant all on public.campaign_research, public.competitor_posts to service_role;

alter table public.campaign_research enable row level security;
alter table public.competitor_posts enable row level security;

create policy "campaign research: members read" on public.campaign_research
  for select to authenticated using (private.is_workspace_member(workspace_id));
create policy "competitor posts: members read" on public.competitor_posts
  for select to authenticated using (private.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------- shared quotas

-- Some network APIs give the whole app, not each creator, a small daily
-- allowance (YouTube: 100 searches a day). This counts what the app has used.
create table public.api_quota_usage (
  api text not null check (char_length(api) between 1 and 50),
  day date not null,
  used int not null check (used >= 0),
  primary key (api, day)
);
revoke all on public.api_quota_usage from anon, authenticated;
grant all on public.api_quota_usage to service_role;
alter table public.api_quota_usage enable row level security;

-- Takes p_cost units of today's allowance, or returns false and takes nothing
-- when that would pass p_daily_limit. One statement, so requests arriving
-- together cannot overshoot. The day is the API's own day (p_time_zone).
create function public.claim_api_quota(p_api text, p_cost int, p_daily_limit int, p_time_zone text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  counted int;
begin
  if p_cost is null or p_cost < 1 or p_daily_limit is null or p_cost > p_daily_limit then
    return false;
  end if;
  insert into public.api_quota_usage as u (api, day, used)
  values (p_api, (now() at time zone p_time_zone)::date, p_cost)
  on conflict (api, day) do update set used = u.used + p_cost
    where u.used + p_cost <= p_daily_limit
  returning u.used into counted;
  return counted is not null;
end;
$$;
revoke all on function public.claim_api_quota(text, int, int, text) from public, anon, authenticated;
grant execute on function public.claim_api_quota(text, int, int, text) to service_role;
