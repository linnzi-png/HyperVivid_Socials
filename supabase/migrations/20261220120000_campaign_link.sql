-- A campaign can carry the web address it sends people to. Posts made from the
-- campaign's ideas put it on their closing slide or scene and in the caption.

alter table public.campaigns
  add column link text
  constraint campaigns_link_shape check (link is null or (char_length(link) <= 300 and link ~ '^https://[^[:space:]]+$'));

-- Writes to campaigns are granted column by column, so the new one needs its own grant.
grant insert (link), update (link) on public.campaigns to authenticated;
