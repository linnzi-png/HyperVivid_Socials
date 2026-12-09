-- AI writing: a per-workspace daily count, so usage (and the bill) stays bounded.

create table public.ai_usage (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('caption')),
  requests int not null default 0 check (requests >= 0),
  primary key (workspace_id, day, kind)
);

alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;
grant select on public.ai_usage to authenticated;
grant all on public.ai_usage to service_role;

create policy "ai usage: members read" on public.ai_usage
  for select to authenticated using (private.is_workspace_member(workspace_id));

-- Counts one request against today's limit (UTC). Returns false, and counts
-- nothing, when the workspace has already reached the limit. The check and the
-- count are one statement, so requests arriving together cannot overshoot.
create function public.record_ai_request(p_workspace_id uuid, p_kind text, p_daily_limit int)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  counted int;
begin
  if not private.is_workspace_member(p_workspace_id) then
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

revoke all on function public.record_ai_request(uuid, text, int) from public, anon;
grant execute on function public.record_ai_request(uuid, text, int) to authenticated, service_role;
