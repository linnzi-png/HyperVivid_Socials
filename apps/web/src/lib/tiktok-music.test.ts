import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetTikTokMusic, listTrendingTracks, parseTrendingTracks } from "./tiktok-music";

const track = (over: Record<string, unknown> = {}) => ({
  commercial_music_id: "100",
  commercial_music_name: "Sunny Side",
  artist: "The Examples",
  thumbnail_url: "https://p16.tiktokcdn.test/cover.jpeg",
  rank_position: 1,
  full_duration_song_clip: { song_clip_id: "-1", preview_url: "", duration: 0 },
  trending_song_clip: { song_clip_id: "7584037896080918529", preview_url: "https://sf16.tiktokcdn.test/clip.mp3", duration: 28 },
  ...over,
});
const answer = (list: unknown[]) => ({ data: { list }, error: { code: "ok", message: "", log_id: "x" } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("parseTrendingTracks", () => {
  it("reads the trending clip of each track, in rank order", () => {
    const tracks = parseTrendingTracks(
      answer([
        track({ rank_position: 2, commercial_music_name: "Second", trending_song_clip: { song_clip_id: "22", preview_url: "https://a.test/2.mp3", duration: 15 } }),
        track(),
      ]),
    );
    expect(tracks.map((t) => t.name)).toEqual(["Sunny Side", "Second"]);
    expect(tracks[0]).toEqual({
      id: "7584037896080918529",
      name: "Sunny Side",
      artist: "The Examples",
      previewUrl: "https://sf16.tiktokcdn.test/clip.mp3",
      seconds: 28,
      coverUrl: "https://p16.tiktokcdn.test/cover.jpeg",
      rank: 1,
    });
  });

  it("leaves out tracks with no usable clip, nothing to listen to or no name, and repeats", () => {
    const tracks = parseTrendingTracks(
      answer([
        track({ trending_song_clip: { song_clip_id: "-1", preview_url: "https://a.test/x.mp3" } }),
        track({ trending_song_clip: { song_clip_id: "5", preview_url: "http://a.test/plain.mp3" } }),
        track({ commercial_music_name: " ", trending_song_clip: { song_clip_id: "6", preview_url: "https://a.test/6.mp3" } }),
        track({ trending_song_clip: undefined }),
        track(),
        track(),
        "nonsense",
      ]),
    );
    expect(tracks.map((t) => t.id)).toEqual(["7584037896080918529"]);
  });

  it("returns nothing for an answer that is not shaped as documented", () => {
    expect(parseTrendingTracks(null)).toEqual([]);
    expect(parseTrendingTracks({ data: { list: "no" } })).toEqual([]);
  });
});

describe("listTrendingTracks", () => {
  beforeEach(() => forgetTikTokMusic());
  const keys = { clientKey: "key", clientSecret: "secret" };

  it("says so when the TikTok app is not set up, without calling TikTok", async () => {
    const fetch = vi.fn();
    expect(await listTrendingTracks("7DAY", { clientKey: undefined, clientSecret: undefined, fetch })).toEqual({ ok: false, reason: "not_set_up" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gets an app token, reads the list with it and keeps both for the next ask", async () => {
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/v2/oauth/token/") {
        expect(String(init?.body)).toBe("client_key=key&client_secret=secret&grant_type=client_credentials");
        return json({ access_token: "clt.one", expires_in: 7200, token_type: "Bearer" });
      }
      expect(url.searchParams.get("date_range")).toBe("7DAY");
      expect(url.searchParams.get("country_code")).toBe("US");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer clt.one");
      return json(answer([track()]));
    });
    const now = () => 1_000_000;
    const first = await listTrendingTracks("7DAY", { ...keys, fetch, now });
    expect(first.ok && first.tracks).toHaveLength(1);
    await listTrendingTracks("7DAY", { ...keys, fetch, now });
    expect(fetch).toHaveBeenCalledTimes(2); // one token, one list; the second ask used what was kept

    await listTrendingTracks("1DAY", { ...keys, fetch, now });
    expect(fetch).toHaveBeenCalledTimes(3); // another period: a new list, the same token
  });

  it("tells a missing permission apart from a busy or broken TikTok", async () => {
    const refusing = (status: number, code: string) =>
      vi.fn(async (input: string | URL | Request) =>
        new URL(String(input)).pathname === "/v2/oauth/token/"
          ? json({ access_token: "clt.one", expires_in: 7200 })
          : json({ error: { code, message: "no", log_id: "x" } }, status),
      );
    expect(await listTrendingTracks("7DAY", { ...keys, fetch: refusing(401, "scope_not_authorized") })).toEqual({ ok: false, reason: "not_allowed" });
    forgetTikTokMusic();
    expect(await listTrendingTracks("7DAY", { ...keys, fetch: refusing(429, "rate_limit_exceeded") })).toEqual({ ok: false, reason: "busy" });
    forgetTikTokMusic();
    expect(await listTrendingTracks("7DAY", { ...keys, fetch: refusing(500, "internal_error") })).toEqual({ ok: false, reason: "failed" });
  });

  it("fails quietly when TikTok gives no token or cannot be reached", async () => {
    expect(await listTrendingTracks("7DAY", { ...keys, fetch: vi.fn(async () => json({ error: "invalid_client" }, 400)) })).toEqual({ ok: false, reason: "failed" });
    expect(await listTrendingTracks("7DAY", { ...keys, fetch: vi.fn(async () => Promise.reject(new Error("offline"))) })).toEqual({ ok: false, reason: "failed" });
  });
});
