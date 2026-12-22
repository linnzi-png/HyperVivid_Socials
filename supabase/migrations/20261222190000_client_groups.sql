-- Client groups: an agency keeps each client's accounts apart.
--
-- A client is a row in public.brands (there since the foundation, unused
-- until now). A connected account can belong to one client, or to none.
-- The app refuses a post that mixes accounts of different clients.

alter table public.social_connections
  add column brand_id uuid references public.brands (id) on delete set null;
create index social_connections_brand_id_idx on public.social_connections (brand_id);

-- The client must belong to the account's own workspace.
create function private.guard_connection_brand() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.brand_id is not null and not exists (
    select 1 from public.brands b
    where b.id = new.brand_id and b.workspace_id = new.workspace_id and b.archived_at is null
  ) then
    raise exception 'client_not_in_workspace' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_connection_brand() from public;

create trigger social_connections_guard_brand
  before insert or update of brand_id, workspace_id on public.social_connections
  for each row execute function private.guard_connection_brand();

-- Members may move an account between clients, and change nothing else on it.
grant update (brand_id) on public.social_connections to authenticated;
create policy "connections: members set client" on public.social_connections
  for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
