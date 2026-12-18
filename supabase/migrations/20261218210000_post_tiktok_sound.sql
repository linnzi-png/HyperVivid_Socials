-- A TikTok track the creator picked for a video post. TikTok adds it to the
-- video when the post goes out; other networks ignore it. Kept with its name
-- and artist so the post can say which sound it carries.
alter table public.posts
  add column tiktok_sound jsonb
  constraint posts_tiktok_sound_shape check (
    tiktok_sound is null
    or (
      jsonb_typeof(tiktok_sound) = 'object'
      and jsonb_typeof(tiktok_sound -> 'id') = 'string'
      and tiktok_sound ->> 'id' ~ '^[0-9]{1,32}$'
      and jsonb_typeof(tiktok_sound -> 'name') = 'string'
      and char_length(tiktok_sound ->> 'name') <= 200
      and jsonb_typeof(tiktok_sound -> 'artist') = 'string'
      and char_length(tiktok_sound ->> 'artist') <= 200
    )
  );

comment on column public.posts.tiktok_sound is
  'TikTok Commercial Music Library clip picked for this post: {id (song_clip_id), name, artist}. Null for none.';

-- Writes to posts are granted column by column. A sound is set when the post
-- is created and not changed afterwards, so insert is all that is needed.
grant insert (tiktok_sound) on public.posts to authenticated;
