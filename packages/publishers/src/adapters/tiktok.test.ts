import { describe, expect, it } from "vitest";
import { PublisherError, type AdapterContext, type PublishRequest } from "../index";
import {
  TIKTOK_CHUNK_BYTES,
  TIKTOK_MAX_SINGLE_CHUNK_BYTES,
  createTikTokAdapter,
  planTikTokChunks,
} from "./tiktok";
import { FIXED_NOW, fakeFetch, json, mediaResponse, type FakeFetch } from "./fake-fetch.test-util";

const API = "https://open.tiktokapis.com/v2";
const MEDIA_URL = "https://storage.test/signed/v.mp4";
const context: AdapterContext = { tokens: { accessToken: "act.1", refreshToken: "rft.1", scopes: [] } };

function adapter(f: FakeFetch) {
  return createTikTokAdapter({ clientId: "ck", clientSecret: "cs", fetch: f.fetch, now: () => FIXED_NOW });
}

function listPosts(f: FakeFetch, limit: number) {
  const list = adapter(f).listRecentPosts;
  if (!list) throw new Error("this adapter cannot list posts");
  return list(context, request().account, limit);
}

function request(overrides: Partial<PublishRequest> = {}, size = 1_000_000): PublishRequest {
  return {
    account: { network: "tiktok", kind: "personal", remoteId: "open-1", displayName: "Me" },
    format: "short_video",
    caption: "Hello #fyp",
    media: [{ id: "m1", kind: "video", mimeType: "video/mp4", sizeBytes: size, url: MEDIA_URL, durationSeconds: 30 }],
    visibility: "private",
    idempotencyKey: "post-1:acct-1",
    ...overrides,
  };
}

const ok = { code: "ok", message: "", log_id: "l" };

function creatorInfo(options = ["SELF_ONLY"], extra: Record<string, unknown> = {}) {
  return json({
    data: { privacy_level_options: options, comment_disabled: false, duet_disabled: true, stitch_disabled: false, max_video_post_duration_sec: 600, ...extra },
    error: ok,
  });
}

async function rejection(promise: Promise<unknown>): Promise<PublisherError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PublisherError);
    return error as PublisherError;
  }
  throw new Error("expected a rejection");
}

describe("planTikTokChunks", () => {
  it("sends files up to 64 MB as one chunk", () => {
    expect(planTikTokChunks(1_000)).toEqual({ videoSize: 1_000, chunkSize: 1_000, totalChunkCount: 1, chunkLengths: [1_000] });
    expect(planTikTokChunks(4 * 1024 * 1024).totalChunkCount).toBe(1);
    expect(planTikTokChunks(TIKTOK_MAX_SINGLE_CHUNK_BYTES).totalChunkCount).toBe(1);
  });

  it("splits larger files, rounding the count down and merging the remainder into the last chunk", () => {
    const size = TIKTOK_MAX_SINGLE_CHUNK_BYTES + 1;
    const plan = planTikTokChunks(size);
    expect(plan.chunkSize).toBe(TIKTOK_CHUNK_BYTES);
    expect(plan.totalChunkCount).toBe(Math.floor(size / TIKTOK_CHUNK_BYTES)); // 3
    expect(plan.chunkLengths.reduce((a, b) => a + b, 0)).toBe(size);
    expect(plan.chunkLengths.at(-1)).toBe(size - 2 * TIKTOK_CHUNK_BYTES);
  });

  it("keeps every chunk inside TikTok's 5-64 MB rule and the last under 128 MB, up to 4 GB", () => {
    for (const size of [70_000_000, 100 * 1024 * 1024, 1_234_567_890, 4 * 1024 * 1024 * 1024]) {
      const plan = planTikTokChunks(size);
      expect(plan.totalChunkCount).toBe(Math.floor(size / plan.chunkSize));
      expect(plan.totalChunkCount).toBeLessThanOrEqual(1000);
      expect(plan.chunkLengths.reduce((a, b) => a + b, 0)).toBe(size);
      for (const length of plan.chunkLengths.slice(0, -1)) expect(length).toBe(plan.chunkSize);
      const last = plan.chunkLengths.at(-1) ?? 0;
      expect(last).toBeGreaterThanOrEqual(5 * 1024 * 1024);
      expect(last).toBeLessThan(128_000_000);
    }
  });

  it("refuses empty and over-4 GB files", () => {
    expect(() => planTikTokChunks(0)).toThrow(RangeError);
    expect(() => planTikTokChunks(4 * 1024 * 1024 * 1024 + 1)).toThrow(RangeError);
  });
});

describe("TikTok auth", () => {
  it("builds the Login Kit URL with comma-separated scopes and state, without PKCE", () => {
    const url = adapter(fakeFetch()).getAuthorizationUrl({ redirectUri: "https://app.test/cb", state: "st-1", codeChallenge: "abc" });
    expect(url.origin + url.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
    expect(url.searchParams.get("client_key")).toBe("ck");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("user.info.basic,user.info.stats,video.upload,video.publish,video.list");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.test/cb");
    expect(url.searchParams.get("state")).toBe("st-1");
    expect(url.searchParams.has("code_challenge")).toBe(false);
  });

  it("exchanges a code and parses tokens, expiries and comma-separated scopes", async () => {
    const f = fakeFetch().on("POST", `${API}/oauth/token/`, () =>
      json({
        access_token: "act.new",
        expires_in: 86400,
        open_id: "open-1",
        refresh_token: "rft.new",
        refresh_expires_in: 31536000,
        scope: "user.info.basic,video.publish",
        token_type: "Bearer",
      }),
    );
    const tokens = await adapter(f).exchangeCode({ code: "c0de", redirectUri: "https://app.test/cb" });
    expect(tokens).toEqual({
      accessToken: "act.new",
      refreshToken: "rft.new",
      expiresAt: new Date(FIXED_NOW.getTime() + 86400_000),
      refreshExpiresAt: new Date(FIXED_NOW.getTime() + 31536000_000),
      scopes: ["user.info.basic", "video.publish"],
    });
    const form = f.calls[0]?.form;
    expect(form?.get("client_key")).toBe("ck");
    expect(form?.get("client_secret")).toBe("cs");
    expect(form?.get("grant_type")).toBe("authorization_code");
    expect(form?.get("code")).toBe("c0de");
    expect(f.calls[0]?.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
  });

  it("maps a token error body (even with HTTP 200) to auth_expired", async () => {
    const f = fakeFetch().on("POST", `${API}/oauth/token/`, () =>
      json({ error: "invalid_grant", error_description: "Authorization code is expired.", log_id: "x" }),
    );
    const error = await rejection(adapter(f).refreshTokens(context.tokens));
    expect(error.code).toBe("auth_expired");
    expect(error.remoteCode).toBe("invalid_grant");
    expect(f.calls[0]?.form.get("grant_type")).toBe("refresh_token");
    expect(f.calls[0]?.form.get("refresh_token")).toBe("rft.1");
  });

  it("lists the connected user from user info", async () => {
    const f = fakeFetch().on("GET", `${API}/user/info/`, () =>
      json({ data: { user: { open_id: "open-1", display_name: "Ana", avatar_url: "https://p.test/a.jpg" } }, error: ok }),
    );
    expect(await adapter(f).listAccounts(context)).toEqual([
      { network: "tiktok", kind: "personal", remoteId: "open-1", displayName: "Ana", avatarUrl: "https://p.test/a.jpg" },
    ]);
    expect(f.calls[0]?.url.searchParams.get("fields")).toBe("open_id,union_id,avatar_url,display_name");
    expect(f.calls[0]?.headers.get("authorization")).toBe("Bearer act.1");
  });

  it("revokes with client credentials", async () => {
    const f = fakeFetch().on("POST", `${API}/oauth/revoke/`, () => json({}));
    await adapter(f).revoke?.(context.tokens);
    expect(f.calls[0]?.form.get("token")).toBe("act.1");
  });
});

describe("TikTok publish", () => {
  function publishRoutes(size: number, options?: string[]) {
    let uploaded = 0;
    const f = fakeFetch()
      .on("POST", `${API}/post/publish/creator_info/query/`, () => creatorInfo(options))
      .on("GET", MEDIA_URL, () => mediaResponse(size))
      .on("POST", `${API}/post/publish/video/init/`, () =>
        json({ data: { publish_id: "v_pub_1", upload_url: "https://upload.tiktok.test/u?id=1" }, error: ok }),
      )
      .on("PUT", "https://upload.tiktok.test/u", (call) => {
        uploaded += call.body.length;
        return new Response(null, { status: uploaded >= size ? 201 : 206 });
      });
    return f;
  }

  it("posts a small file as a single chunk and returns processing", async () => {
    const size = 3_000_000;
    const f = publishRoutes(size);
    const result = await adapter(f).publish(context, request({}, size));
    expect(result).toEqual({ status: "processing", remotePublishId: "v_pub_1", checkAfterMs: 10_000 });

    const init = f.callsTo("POST", `${API}/post/publish/video/init/`)[0]?.json();
    expect(init).toEqual({
      post_info: {
        privacy_level: "SELF_ONLY",
        title: "Hello #fyp",
        disable_comment: false,
        disable_duet: true, // forced by creator_info
        disable_stitch: false,
        brand_content_toggle: false,
        brand_organic_toggle: false,
        is_aigc: false,
      },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: size, total_chunk_count: 1 },
    });
    const puts = f.callsTo("PUT", "https://upload.tiktok.test/u");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.headers.get("content-range")).toBe(`bytes 0-${size - 1}/${size}`);
    expect(puts[0]?.headers.get("content-type")).toBe("video/mp4");
    expect(puts[0]?.url.searchParams.get("id")).toBe("1"); // full upload_url, query included
  });

  it("uploads a large file in sequential chunks with correct Content-Range headers", async () => {
    const size = 70_000_000;
    const f = publishRoutes(size);
    await adapter(f).publish(context, request({}, size));

    const init = f.callsTo("POST", `${API}/post/publish/video/init/`)[0]?.json() as { source_info: Record<string, number> };
    expect(init.source_info).toEqual({ source: "FILE_UPLOAD", video_size: size, chunk_size: TIKTOK_CHUNK_BYTES, total_chunk_count: 4 });
    const ranges = f.callsTo("PUT", "https://upload.tiktok.test/u").map((c) => [c.headers.get("content-range"), c.body.length]);
    const c = TIKTOK_CHUNK_BYTES;
    expect(ranges).toEqual([
      [`bytes 0-${c - 1}/${size}`, c],
      [`bytes ${c}-${2 * c - 1}/${size}`, c],
      [`bytes ${2 * c}-${3 * c - 1}/${size}`, c],
      [`bytes ${3 * c}-${size - 1}/${size}`, size - 3 * c],
    ]);
  }, 30_000); // moves 70 MB through the fake fetch; slow on shared CI runners

  it("retries a chunk once on a 5xx", async () => {
    const size = 2_000_000;
    let failures = 1;
    const f = fakeFetch()
      .on("POST", `${API}/post/publish/creator_info/query/`, () => creatorInfo())
      .on("GET", MEDIA_URL, () => mediaResponse(size))
      .on("POST", `${API}/post/publish/video/init/`, () => json({ data: { publish_id: "p", upload_url: "https://upload.tiktok.test/u" }, error: ok }))
      .on("PUT", "https://upload.tiktok.test/u", () => new Response(null, { status: failures-- > 0 ? 503 : 201 }));
    await adapter(f).publish(context, request({}, size));
    expect(f.callsTo("PUT", "https://upload.tiktok.test/u")).toHaveLength(2);
  });

  it("gives up on the last chunk as outcome_unknown, since TikTok may already be posting it", async () => {
    const size = 2_000_000;
    const f = fakeFetch()
      .on("POST", `${API}/post/publish/creator_info/query/`, () => creatorInfo())
      .on("GET", MEDIA_URL, () => mediaResponse(size))
      .on("POST", `${API}/post/publish/video/init/`, () => json({ data: { publish_id: "p", upload_url: "https://upload.tiktok.test/u" }, error: ok }))
      .on("PUT", "https://upload.tiktok.test/u", () => {
        throw new TypeError("socket hang up");
      });
    const error = await rejection(adapter(f).publish(context, request({}, size)));
    expect(error.code).toBe("outcome_unknown");
    expect(error.retryable).toBe(false);
  });

  it("refuses a visibility creator_info does not allow, before uploading anything", async () => {
    const f = publishRoutes(1000, ["SELF_ONLY"]);
    const error = await rejection(adapter(f).publish(context, request({ visibility: "public" })));
    expect(error.code).toBe("validation_failed");
    expect(error.message).toMatch(/allowed: SELF_ONLY/);
    expect(error.message).toMatch(/audit/);
    expect(f.callsTo("POST", `${API}/post/publish/video/init/`)).toHaveLength(0);
    expect(f.callsTo("GET", MEDIA_URL)).toHaveLength(0);
  });

  it("maps public to PUBLIC_TO_EVERYONE when allowed", async () => {
    const f = publishRoutes(1000, ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]);
    await adapter(f).publish(context, request({ visibility: "public" }, 1000));
    const init = f.callsTo("POST", `${API}/post/publish/video/init/`)[0]?.json() as { post_info: { privacy_level: string } };
    expect(init.post_info.privacy_level).toBe("PUBLIC_TO_EVERYONE");
  });

  it("adds the picked TikTok sound to the post, and nothing when none was picked", async () => {
    const f = publishRoutes(1000);
    await adapter(f).publish(context, request({ options: { musicSoundId: "7584037896080918529" } }, 1000));
    const init = f.callsTo("POST", `${API}/post/publish/video/init/`)[0]?.json() as { post_info: Record<string, unknown> };
    expect(init.post_info.music_sound_info).toEqual({ music_sound_id: "7584037896080918529" });
  });

  it("validate() rejects a sound id TikTok would not give out", () => {
    const a = adapter(fakeFetch());
    expect(a.validate?.(request({ options: { musicSoundId: "-1" } })).map((i) => i.code)).toEqual(["invalid_option"]);
    expect(a.validate?.(request({ options: { musicSoundId: 12 } })).map((i) => i.code)).toEqual(["invalid_option"]);
    expect(a.validate?.(request({ options: { musicSoundId: "7584037896080918529" } }))).toEqual([]);
  });

  it("validate() rejects carousels and over-long UTF-16 captions", () => {
    const a = adapter(fakeFetch());
    expect(a.validate?.(request({ format: "carousel" })).map((i) => i.code)).toEqual(["unsupported_format"]);
    expect(a.validate?.(request({ caption: "😀".repeat(1101) })).map((i) => i.code)).toEqual(["caption_too_long"]);
    expect(a.validate?.(request({ options: { isAigc: "yes" } })).map((i) => i.code)).toEqual(["invalid_option"]);
  });
});

describe("TikTok status and errors", () => {
  it("polls status: processing, then published with the public post id", async () => {
    const responses = [
      { status: "PROCESSING_UPLOAD", uploaded_bytes: 10 },
      { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [730000000000001] },
    ];
    const f = fakeFetch().on("POST", `${API}/post/publish/status/fetch/`, () => json({ data: responses.shift(), error: ok }));
    const a = adapter(f);
    expect(await a.getPublishStatus(context, "v_pub_1")).toEqual({ status: "processing", remotePublishId: "v_pub_1", checkAfterMs: 10_000 });
    const done = await a.getPublishStatus(context, "v_pub_1");
    expect(done).toMatchObject({ status: "published", publishedAt: FIXED_NOW });
    expect(f.calls[0]?.json()).toEqual({ publish_id: "v_pub_1" });
  });

  it("maps FAILED with a fail_reason", async () => {
    const f = fakeFetch().on("POST", `${API}/post/publish/status/fetch/`, () =>
      json({ data: { status: "FAILED", fail_reason: "duration_check_failed" }, error: ok }),
    );
    const error = await rejection(adapter(f).getPublishStatus(context, "p"));
    expect(error.code).toBe("media_rejected");
    expect(error.remoteCode).toBe("duration_check_failed");
  });

  it("maps 401 access_token_invalid to auth_expired", async () => {
    const f = fakeFetch().on("POST", `${API}/post/publish/creator_info/query/`, () =>
      json({ error: { code: "access_token_invalid", message: "expired", log_id: "x" } }, { status: 401 }),
    );
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("auth_expired");
    expect(error.needsUserAction).toBe(true);
  });

  it("maps 429 with Retry-After to rate_limited", async () => {
    const f = fakeFetch().on("POST", `${API}/post/publish/status/fetch/`, () =>
      json({ error: { code: "rate_limit_exceeded", message: "slow", log_id: "x" } }, { status: 429, headers: { "Retry-After": "30" } }),
    );
    const error = await rejection(adapter(f).getPublishStatus(context, "p"));
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterMs).toBe(30_000);
  });

  it("maps 5xx and fetch failures to network_unavailable", async () => {
    const f = fakeFetch().on("GET", `${API}/user/info/`, () => new Response("bad gateway", { status: 502 }));
    expect((await rejection(adapter(f).listAccounts(context))).code).toBe("network_unavailable");

    const broken = createTikTokAdapter({
      clientId: "ck",
      clientSecret: "cs",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    const error = await rejection(broken.listAccounts(context));
    expect(error.code).toBe("network_unavailable");
    expect(error.retryable).toBe(true);
  });

  it("tells the person to set the TikTok account to private when the app is not approved yet", async () => {
    const f = fakeFetch().on("POST", `${API}/post/publish/creator_info/query/`, () =>
      json(
        { error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "Please review our integration guidelines", log_id: "x" } },
        { status: 403 },
      ),
    );
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("permission_missing");
    expect(error.message).toMatch(/set to private/);
    expect(error.message).not.toMatch(/integration guidelines/);
  });

  it("maps HTTP-200 spam_risk_too_many_posts from creator_info to rate_limited", async () => {
    const f = fakeFetch().on("POST", `${API}/post/publish/creator_info/query/`, () =>
      json({ data: {}, error: { code: "spam_risk_too_many_posts", message: "cap", log_id: "x" } }),
    );
    expect((await rejection(adapter(f).publish(context, request()))).code).toBe("rate_limited");
  });

  it("lists the account's newest videos with their numbers, page by page", async () => {
    const video = (id: string, views: number) => ({
      id,
      title: `Video ${id}`,
      share_url: `https://www.tiktok.com/@me/video/${id}`,
      cover_image_url: `https://cdn.test/${id}.jpg`,
      create_time: 1_796_000_000,
      view_count: views,
      like_count: 5,
      comment_count: 2,
      share_count: 1,
    });
    const f = fakeFetch()
      .on("POST", `${API}/video/list/`, () => json({ data: { videos: [video("1", 100), video("2", 50)], cursor: 111, has_more: true }, error: { code: "ok" } }), 1)
      .on("POST", `${API}/video/list/`, () => json({ data: { videos: [video("3", 7)], cursor: 222, has_more: false }, error: { code: "ok" } }));
    const posts = await listPosts(f, 30);

    expect(posts.map((p) => p.remotePostId)).toEqual(["1", "2", "3"]);
    expect(posts[0]).toEqual({
      remotePostId: "1",
      title: "Video 1",
      url: "https://www.tiktok.com/@me/video/1",
      thumbnailUrl: "https://cdn.test/1.jpg",
      publishedAt: new Date(1_796_000_000_000),
      metrics: { remotePostId: "1", fetchedAt: FIXED_NOW, views: 100, likes: 5, comments: 2, shares: 1 },
    });
    const calls = f.callsTo("POST", `${API}/video/list/`);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url.searchParams.get("fields")).toContain("view_count");
    expect(calls[0]?.json()).toEqual({ max_count: 20 });
    expect(calls[1]?.json()).toEqual({ max_count: 20, cursor: 111 });
  });

  it("stops listing at the number of videos asked for", async () => {
    const f = fakeFetch().on("POST", `${API}/video/list/`, (call) => {
      const count = (call.json() as { max_count: number }).max_count;
      const videos = Array.from({ length: count }, (_, i) => ({ id: `v${i}` }));
      return json({ data: { videos, cursor: 1, has_more: true }, error: { code: "ok" } });
    });
    const posts = await listPosts(f, 5);
    expect(posts).toHaveLength(5);
    expect(f.callsTo("POST", `${API}/video/list/`)[0]?.json()).toEqual({ max_count: 5 });
  });

  it("reads numbers for given videos, twenty at a time", async () => {
    const f = fakeFetch().on("POST", `${API}/video/query/`, (call) => {
      const ids = (call.json() as { filters: { video_ids: string[] } }).filters.video_ids;
      return json({ data: { videos: ids.map((id) => ({ id, view_count: 9 })) }, error: { code: "ok" } });
    });
    const ids = Array.from({ length: 25 }, (_, i) => String(i));
    const metrics = await adapter(f).fetchPostMetrics(context, ids);
    expect(metrics).toHaveLength(25);
    expect(metrics[24]).toEqual({ remotePostId: "24", fetchedAt: FIXED_NOW, views: 9 });
    const calls = f.callsTo("POST", `${API}/video/query/`);
    expect(calls.map((c) => (c.json() as { filters: { video_ids: string[] } }).filters.video_ids.length)).toEqual([20, 5]);
  });

  it("reads the follower count", async () => {
    const f = fakeFetch().on("GET", `${API}/user/info/`, () => json({ data: { user: { open_id: "open-1", follower_count: 321 } }, error: { code: "ok" } }));
    expect(await adapter(f).fetchAccountMetrics(context, request().account)).toEqual({
      remoteAccountId: "open-1",
      fetchedAt: FIXED_NOW,
      followers: 321,
    });
  });

  it("reports a missing permission when listing videos", async () => {
    const f = fakeFetch().on("POST", `${API}/video/list/`, () =>
      json({ data: {}, error: { code: "scope_not_authorized", message: "no", log_id: "x" } }, { status: 401 }),
    );
    const error = await rejection(listPosts(f, 10));
    expect(error.remoteCode).toBe("scope_not_authorized");
  });
});
