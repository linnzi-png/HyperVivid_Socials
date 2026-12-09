-- Editing an unsent post in one transaction.
--
-- The edit locks the post and every one of its targets first. The worker's
-- claim skips locked rows, so it can never pick up a half-changed post, and a
-- second save of the same post waits its turn. If the post has started going
-- out, the edit is refused and nothing changes: the schedule stays as it was.
-- It is also refused when the post changed after the editor loaded it (another
-- tab or teammate saved first), so an old copy can never overwrite newer work
-- or reattach files that the newer save removed.

create function public.save_post_edit(
  p_post_id uuid,
  p_expected_updated_at timestamptz,
  p_caption text,
  p_title text,
  p_format public.post_format,
  p_visibility public.post_visibility,
  p_media jsonb,
  p_connection_ids uuid[],
  p_publish_at timestamptz
) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
  post_status public.post_status;
  last_change timestamptz;
  conns uuid[] := coalesce(p_connection_ids, '{}');
  media jsonb := coalesce(p_media, '[]'::jsonb);
  old_alt jsonb;
  removed text[];
begin
  select p.workspace_id, p.status, p.updated_at into ws, post_status, last_change
  from public.posts p where p.id = p_post_id for update;
  if ws is null or not private.is_workspace_member(ws) then
    raise exception 'post_not_found' using errcode = 'P0002';
  end if;

  if last_change is distinct from p_expected_updated_at then
    raise exception 'post_changed' using errcode = 'P0001';
  end if;

  perform 1 from public.post_targets t where t.post_id = p_post_id for update;
  if post_status not in ('draft', 'scheduled') or exists (
    select 1 from public.post_targets t
    where t.post_id = p_post_id and t.status not in ('draft', 'scheduled')
  ) then
    raise exception 'post_not_editable' using errcode = 'P0001';
  end if;

  update public.posts
  set caption = p_caption, title = p_title, format = p_format, visibility = p_visibility, status = 'draft'
  where id = p_post_id;

  -- Files: positions are rewritten so the order matches what the creator sees.
  select coalesce(jsonb_object_agg(m.storage_path, m.alt_text), '{}'::jsonb) into old_alt
  from public.post_media m where m.post_id = p_post_id;
  select coalesce(array_agg(m.storage_path), '{}') into removed
  from public.post_media m
  where m.post_id = p_post_id
    and m.storage_path not in (select e.m ->> 'storage_path' from jsonb_array_elements(media) as e(m));
  delete from public.post_media m where m.post_id = p_post_id;
  insert into public.post_media
    (post_id, storage_path, kind, mime_type, size_bytes, position, width, height, duration_seconds, alt_text)
  select p_post_id, e.m ->> 'storage_path', e.m ->> 'kind', e.m ->> 'mime_type', (e.m ->> 'size_bytes')::bigint,
         (e.ord - 1)::smallint, (e.m ->> 'width')::int, (e.m ->> 'height')::int,
         (e.m ->> 'duration_seconds')::numeric, old_alt ->> (e.m ->> 'storage_path')
  from jsonb_array_elements(media) with ordinality as e(m, ord);

  -- Accounts: drop the ones no longer picked (and any whose account was disconnected), add the new ones.
  delete from public.post_targets t
  where t.post_id = p_post_id and (t.connection_id is null or t.connection_id <> all (conns));
  insert into public.post_targets (post_id, connection_id)
  select distinct p_post_id, c
  from unnest(conns) as c
  where not exists (
    select 1 from public.post_targets t where t.post_id = p_post_id and t.connection_id = c
  );

  if p_publish_at is not null then
    update public.posts set status = 'scheduled', publish_at = p_publish_at where id = p_post_id;
  end if;
  return removed;
end;
$$;

revoke all on function public.save_post_edit(uuid, timestamptz, text, text, public.post_format, public.post_visibility, jsonb, uuid[], timestamptz)
  from public, anon;
grant execute on function public.save_post_edit(uuid, timestamptz, text, text, public.post_format, public.post_visibility, jsonb, uuid[], timestamptz)
  to authenticated, service_role;

-- The claim now also takes a shared lock on the post. A post that is being
-- edited or rescheduled is skipped, and once the lock is taken the post's
-- status and time are checked again as they are now, not as they were when
-- the claim started.
create or replace function public.claim_due_targets(batch_size int default 10)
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
    for share of p skip locked
  )
  returning t.*;
$$;
