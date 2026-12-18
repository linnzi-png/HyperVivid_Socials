import { CLIP_ID, type TikTokTrack, type TrackListResult, type TrackPeriod } from "./tiktok-sound";

/**
 * Trending tracks from TikTok's Commercial Music Library, which a creator can
 * add to a video posted through Amplivid. As TikTok's "Add music to a post"
 * guide and "Get Popular Tracks" reference describe it (both dated
 * 2026-12-16): the list is read with the app's own token, not a creator's,
 * and the picked clip's id goes out with the post.
 */

const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const LIST_URL = "https://open.tiktokapis.com/v2/discovery/cml/trending_list/";

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const httpsUrl = (value: unknown): string | null => {
  const url = text(value);
  return url && url.startsWith("https://") ? url : null;
};
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * Reads TikTok's answer into tracks a creator can pick. The clip offered is
 * the trending part of the song, the part people know it by. A track with no
 * usable clip or nothing to listen to is left out, and so is anything not
 * shaped as documented.
 */
export function parseTrendingTracks(body: unknown): TikTokTrack[] {
  const list = record(record(body)?.data)?.list;
  if (!Array.isArray(list)) return [];
  const tracks: TikTokTrack[] = [];
  const seen = new Set<string>();
  for (const [index, item] of list.entries()) {
    const track = record(item);
    const clip = record(track?.trending_song_clip);
    const id = text(clip?.song_clip_id);
    const name = text(track?.commercial_music_name);
    const previewUrl = httpsUrl(clip?.preview_url);
    if (!track || !id || !CLIP_ID.test(id) || !name || !previewUrl || seen.has(id)) continue;
    seen.add(id);
    const seconds = typeof clip?.duration === "number" && clip.duration > 0 ? clip.duration : null;
    const rank = typeof track.rank_position === "number" ? track.rank_position : index + 1;
    tracks.push({
      id,
      name: name.slice(0, 200),
      artist: (text(track.artist) ?? "").slice(0, 200),
      previewUrl,
      seconds,
      coverUrl: httpsUrl(track.thumbnail_url),
      rank,
    });
  }
  return tracks.sort((a, b) => a.rank - b.rank);
}

type Fetch = typeof fetch;
interface Deps {
  clientKey: string | undefined;
  clientSecret: string | undefined;
  fetch: Fetch;
  now: () => number;
}

// Kept for as long as this server instance lives. TikTok allows 50 list calls a
// minute for the whole app, and the list changes slowly, so it is asked rarely.
const TOKEN_MARGIN_MS = 5 * 60_000;
const LIST_TTL_MS = 30 * 60_000;
let token: { value: string; expiresAt: number } | null = null;
const lists = new Map<TrackPeriod, { tracks: TikTokTrack[]; until: number }>();

/** For tests: forget the token and the lists kept in memory. */
export function forgetTikTokMusic(): void {
  token = null;
  lists.clear();
}

async function appToken(deps: Deps): Promise<string | null> {
  if (token && token.expiresAt - TOKEN_MARGIN_MS > deps.now()) return token.value;
  const response = await deps.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: deps.clientKey!, client_secret: deps.clientSecret!, grant_type: "client_credentials" }),
    cache: "no-store",
  });
  const body = record(await response.json().catch(() => null));
  const value = text(body?.access_token);
  if (!response.ok || !value) return null;
  const lifetime = typeof body?.expires_in === "number" ? body.expires_in : 7200;
  token = { value, expiresAt: deps.now() + lifetime * 1000 };
  return value;
}

/** This week's (or today's, or this month's) most used tracks in the United States. */
export async function listTrendingTracks(period: TrackPeriod, overrides: Partial<Deps> = {}): Promise<TrackListResult> {
  const deps: Deps = {
    clientKey: process.env.TIKTOK_CLIENT_KEY,
    clientSecret: process.env.TIKTOK_CLIENT_SECRET,
    fetch,
    now: Date.now,
    ...overrides,
  };
  if (!deps.clientKey || !deps.clientSecret) return { ok: false, reason: "not_set_up" };
  const kept = lists.get(period);
  if (kept && kept.until > deps.now()) return { ok: true, tracks: kept.tracks };
  try {
    const bearer = await appToken(deps);
    if (!bearer) return { ok: false, reason: "failed" };
    const url = new URL(LIST_URL);
    url.searchParams.set("genre", "ALL");
    url.searchParams.set("country_code", "US");
    url.searchParams.set("date_range", period);
    const response = await deps.fetch(url, { headers: { authorization: `Bearer ${bearer}` }, cache: "no-store" });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = text(record(record(body)?.error)?.code);
      // The token was refused: ask for a new one next time instead of reusing it.
      if (response.status === 401 && code === "access_token_invalid") token = null;
      console.error("TikTok trending tracks were refused", response.status, code);
      if (code === "scope_not_authorized" || code === "client_not_authorized") return { ok: false, reason: "not_allowed" };
      if (response.status === 429) return { ok: false, reason: "busy" };
      return { ok: false, reason: "failed" };
    }
    const tracks = parseTrendingTracks(body);
    lists.set(period, { tracks, until: deps.now() + LIST_TTL_MS });
    return { ok: true, tracks };
  } catch (error) {
    console.error("Reading TikTok trending tracks failed", error);
    return { ok: false, reason: "failed" };
  }
}
