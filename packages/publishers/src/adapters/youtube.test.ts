import { describe, expect, it } from "vitest";
import { PublisherError, s256CodeChallenge, type AdapterContext, type PublishRequest } from "../index";
import { createYouTubeAdapter } from "./youtube";
import { FIXED_NOW, fakeFetch, json, mediaResponse, type FakeFetch } from "./fake-fetch.test-util";

const MEDIA_URL = "https://storage.test/signed/v.mp4";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";
const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=xyz";
const context: AdapterContext = { tokens: { accessToken: "ya29.a", refreshToken: "1//r", scopes: [] } };

function adapter(f: FakeFetch) {
  return createYouTubeAdapter({ clientId: "cid", clientSecret: "sec", fetch: f.fetch, now: () => FIXED_NOW });
}

function listPosts(f: FakeFetch, limit: number) {
  const list = adapter(f).listRecentPosts;
  if (!list) throw new Error("this adapter cannot list posts");
  return list(context, request().account, limit);
}

function listComments(f: FakeFetch, limit: number) {
  const list = adapter(f).listRecentComments;
  if (!list) throw new Error("this adapter cannot list comments");
  return list(context, request().account, limit);
}

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    account: { network: "youtube", kind: "channel", remoteId: "UC1", displayName: "Ch" },
    format: "video",
    title: "My video",
    caption: "A description",
    media: [{ id: "m1", kind: "video", mimeType: "video/mp4", sizeBytes: 4321, url: MEDIA_URL }],
    visibility: "unlisted",
    idempotencyKey: "k",
    ...overrides,
  };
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

function googleError(status: number, reason: string, headers: Record<string, string> = {}) {
  return json({ error: { code: status, message: `msg ${reason}`, errors: [{ reason, domain: "youtube" }] } }, { status, headers });
}

describe("YouTube auth", () => {
  it("asks for the exact scopes, offline access, consent, state and PKCE", async () => {
    const challenge = await s256CodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"); // RFC 7636 appendix B
    const url = adapter(fakeFetch()).getAuthorizationUrl({ redirectUri: "https://app.test/cb", state: "s1", codeChallenge: challenge });
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly https://www.googleapis.com/auth/youtube.force-ssl",
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("exchanges a code with the verifier and parses space-separated scopes", async () => {
    const f = fakeFetch().on("POST", "https://oauth2.googleapis.com/token", () =>
      json({ access_token: "ya29.n", expires_in: 3599, refresh_token: "1//n", scope: "a b", token_type: "Bearer" }),
    );
    const tokens = await adapter(f).exchangeCode({ code: "4/c", redirectUri: "https://app.test/cb", codeVerifier: "ver" });
    expect(tokens).toEqual({
      accessToken: "ya29.n",
      refreshToken: "1//n",
      expiresAt: new Date(FIXED_NOW.getTime() + 3599_000),
      scopes: ["a", "b"],
    });
    expect(f.calls[0]?.form.get("code_verifier")).toBe("ver");
    expect(f.calls[0]?.form.get("grant_type")).toBe("authorization_code");
  });

  it("keeps the old refresh token when a refresh returns none", async () => {
    const f = fakeFetch().on("POST", "https://oauth2.googleapis.com/token", () => json({ access_token: "ya29.r", expires_in: 3600 }));
    const tokens = await adapter(f).refreshTokens({ accessToken: "old", refreshToken: "1//keep", scopes: ["x"] });
    expect(tokens.refreshToken).toBe("1//keep");
    expect(tokens.scopes).toEqual(["x"]);
  });

  it("maps invalid_grant on refresh to auth_expired", async () => {
    const f = fakeFetch().on("POST", "https://oauth2.googleapis.com/token", () =>
      json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 }),
    );
    expect((await rejection(adapter(f).refreshTokens(context.tokens))).code).toBe("auth_expired");
  });

  it("lists the user's channels", async () => {
    const f = fakeFetch().on("GET", "https://www.googleapis.com/youtube/v3/channels", () =>
      json({ items: [{ id: "UC1", snippet: { title: "Ana", customUrl: "@ana", thumbnails: { default: { url: "https://yt.test/a.jpg" } } } }] }),
    );
    expect(await adapter(f).listAccounts(context)).toEqual([
      { network: "youtube", kind: "channel", remoteId: "UC1", displayName: "Ana", handle: "@ana", avatarUrl: "https://yt.test/a.jpg" },
    ]);
    expect(f.calls[0]?.url.searchParams.get("mine")).toBe("true");
    expect(f.calls[0]?.url.searchParams.get("part")).toBe("snippet");
  });

  it("revokes the refresh token", async () => {
    const f = fakeFetch().on("POST", "https://oauth2.googleapis.com/revoke", () => new Response(null, { status: 200 }));
    await adapter(f).revoke?.(context.tokens);
    expect(f.calls[0]?.form.get("token")).toBe("1//r");
  });
});

describe("YouTube publish", () => {
  it("opens a resumable session, then streams the file to it", async () => {
    const f = fakeFetch()
      .on("GET", MEDIA_URL, () => mediaResponse(4321))
      .on("POST", UPLOAD, () => new Response(null, { status: 200, headers: { Location: SESSION } }))
      .on("PUT", SESSION, () => json({ id: "vid123", status: { uploadStatus: "uploaded" } }, { status: 201 }));
    const result = await adapter(f).publish(context, request({ options: { madeForKids: false } }));
    expect(result).toEqual({
      status: "published",
      remotePostId: "vid123",
      url: "https://www.youtube.com/watch?v=vid123",
      publishedAt: FIXED_NOW,
    });

    const [start] = f.callsTo("POST", UPLOAD);
    expect(start?.url.searchParams.get("uploadType")).toBe("resumable");
    expect(start?.url.searchParams.get("part")).toBe("snippet,status");
    expect(start?.headers.get("x-upload-content-length")).toBe("4321");
    expect(start?.headers.get("x-upload-content-type")).toBe("video/mp4");
    expect(start?.headers.get("authorization")).toBe("Bearer ya29.a");
    expect(start?.json()).toEqual({
      snippet: { title: "My video", description: "A description" },
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
    });

    const [put] = f.callsTo("PUT", SESSION);
    expect(put?.body.length).toBe(4321);
    expect(put?.headers.get("content-type")).toBe("video/mp4");
    expect(put?.headers.get("content-length")).toBe("4321");
  });

  it("maps a quotaExceeded 403 on session start to rate_limited and does not upload", async () => {
    const f = fakeFetch()
      .on("GET", MEDIA_URL, () => mediaResponse(10))
      .on("POST", UPLOAD, () => googleError(403, "quotaExceeded"));
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("rate_limited");
    expect(error.remoteCode).toBe("quotaExceeded");
    expect(f.callsTo("PUT", SESSION)).toHaveLength(0);
  });

  it("maps an expired session (404) to a retryable error", async () => {
    const f = fakeFetch()
      .on("GET", MEDIA_URL, () => mediaResponse(10))
      .on("POST", UPLOAD, () => new Response(null, { status: 200, headers: { Location: SESSION } }))
      .on("PUT", SESSION, () => new Response("gone", { status: 404 }));
    expect((await rejection(adapter(f).publish(context, request()))).code).toBe("network_unavailable");
  });

  it("never retries an upload whose answer was lost or was a server error, since the video may exist", async () => {
    for (const respond of [
      () => {
        throw new TypeError("connection reset");
      },
      () => googleError(500, "backendError"),
    ]) {
      const f = fakeFetch()
        .on("GET", MEDIA_URL, () => mediaResponse(10))
        .on("POST", UPLOAD, () => new Response(null, { status: 200, headers: { Location: SESSION } }))
        .on("PUT", SESSION, respond);
      const error = await rejection(adapter(f).publish(context, request()));
      expect(error.code).toBe("outcome_unknown");
      expect(error.retryable).toBe(false);
    }
  });

  it("validates description bytes and angle brackets", () => {
    const a = adapter(fakeFetch());
    expect(a.validate?.(request({ caption: "é".repeat(2501) })).map((i) => i.code)).toEqual(["caption_too_long"]);
    expect(a.validate?.(request({ title: "<b>" })).map((i) => i.code)).toEqual(["invalid_option"]);
  });
});

describe("YouTube status and errors", () => {
  it("reports a processed video as published and a rejected one as media_rejected", async () => {
    const statuses = [{ uploadStatus: "processed" }, { uploadStatus: "rejected", rejectionReason: "duplicate" }];
    const f = fakeFetch().on("GET", "https://www.googleapis.com/youtube/v3/videos", () =>
      json({ items: [{ id: "vid123", status: statuses.shift() }] }),
    );
    const a = adapter(f);
    expect(await a.getPublishStatus(context, "vid123")).toMatchObject({ status: "published", remotePostId: "vid123" });
    const error = await rejection(a.getPublishStatus(context, "vid123"));
    expect(error.code).toBe("media_rejected");
    expect(error.remoteCode).toBe("duplicate");
  });

  it("maps 401 to auth_expired", async () => {
    const f = fakeFetch().on("GET", "https://www.googleapis.com/youtube/v3/channels", () => googleError(401, "authError"));
    expect((await rejection(adapter(f).listAccounts(context))).code).toBe("auth_expired");
  });

  it("maps 429 with Retry-After", async () => {
    const f = fakeFetch().on("GET", "https://www.googleapis.com/youtube/v3/channels", () =>
      googleError(429, "rateLimitExceeded", { "Retry-After": "Wed, 02 Dec 2026 12:01:00 GMT" }),
    );
    const error = await rejection(adapter(f).listAccounts(context));
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterMs).toBe(60_000);
  });

  it("maps 503 to network_unavailable", async () => {
    const f = fakeFetch().on("GET", "https://www.googleapis.com/youtube/v3/channels", () => googleError(503, "backendError"));
    expect((await rejection(adapter(f).listAccounts(context))).code).toBe("network_unavailable");
  });

  it("maps a failed media download to an error without opening a session", async () => {
    const f = fakeFetch().on("GET", MEDIA_URL, () => new Response("expired", { status: 403 }));
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("unknown");
    expect(f.callsTo("POST", UPLOAD)).toHaveLength(0);
  });

  describe("numbers", () => {
    const API = "https://www.googleapis.com/youtube/v3";
    const account = request().account;

    it("lists the channel's newest uploads with their numbers", async () => {
      const f = fakeFetch()
        .on("GET", `${API}/channels`, () => json({ items: [{ id: "UC1", contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] }))
        .on("GET", `${API}/playlistItems`, () => json({ items: [{ contentDetails: { videoId: "a" } }, { contentDetails: { videoId: "b" } }] }))
        .on("GET", `${API}/videos`, () =>
          json({
            items: [
              {
                id: "b",
                snippet: { title: "Older", publishedAt: "2026-11-01T10:00:00Z", thumbnails: { medium: { url: "https://i.test/b.jpg" } } },
                statistics: { viewCount: "40", commentCount: "1" },
              },
              {
                id: "a",
                snippet: { title: "Newer", publishedAt: "2026-12-01T10:00:00Z", thumbnails: { default: { url: "https://i.test/a.jpg" } } },
                statistics: { viewCount: "1200", likeCount: "30", commentCount: "4" },
              },
            ],
          }),
        );
      const posts = await listPosts(f, 30);

      expect(posts).toEqual([
        {
          remotePostId: "a",
          title: "Newer",
          url: "https://www.youtube.com/watch?v=a",
          thumbnailUrl: "https://i.test/a.jpg",
          publishedAt: new Date("2026-12-01T10:00:00Z"),
          metrics: { remotePostId: "a", fetchedAt: FIXED_NOW, views: 1200, likes: 30, comments: 4 },
        },
        {
          remotePostId: "b",
          title: "Older",
          url: "https://www.youtube.com/watch?v=b",
          thumbnailUrl: "https://i.test/b.jpg",
          publishedAt: new Date("2026-11-01T10:00:00Z"),
          metrics: { remotePostId: "b", fetchedAt: FIXED_NOW, views: 40, comments: 1 },
        },
      ]);
      expect(f.callsTo("GET", `${API}/channels`)[0]?.url.searchParams.get("id")).toBe("UC1");
      const list = f.callsTo("GET", `${API}/playlistItems`)[0]?.url.searchParams;
      expect(list?.get("playlistId")).toBe("UU1");
      expect(list?.get("maxResults")).toBe("30");
      expect(f.callsTo("GET", `${API}/videos`)[0]?.url.searchParams.get("id")).toBe("a,b");
    });

    it("gives an empty list for a channel that has never uploaded", async () => {
      const f = fakeFetch()
        .on("GET", `${API}/channels`, () => json({ items: [{ id: "UC1", contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] }))
        .on("GET", `${API}/playlistItems`, () => googleError(404, "playlistNotFound"));
      expect(await listPosts(f, 30)).toEqual([]);
      expect(f.callsTo("GET", `${API}/videos`)).toHaveLength(0);
    });

    it("reads the subscriber count, unless the channel hides it", async () => {
      const shown = fakeFetch().on("GET", `${API}/channels`, () => json({ items: [{ id: "UC1", statistics: { subscriberCount: "87" } }] }));
      expect(await adapter(shown).fetchAccountMetrics(context, account)).toEqual({ remoteAccountId: "UC1", fetchedAt: FIXED_NOW, followers: 87 });

      const hidden = fakeFetch().on("GET", `${API}/channels`, () =>
        json({ items: [{ id: "UC1", statistics: { subscriberCount: "87", hiddenSubscriberCount: true } }] }),
      );
      expect(await adapter(hidden).fetchAccountMetrics(context, account)).toEqual({ remoteAccountId: "UC1", fetchedAt: FIXED_NOW });
    });

    it("reads numbers for given videos", async () => {
      const f = fakeFetch().on("GET", `${API}/videos`, () => json({ items: [{ id: "a", statistics: { viewCount: "3", likeCount: "1" } }] }));
      expect(await adapter(f).fetchPostMetrics(context, ["a"])).toEqual([{ remotePostId: "a", fetchedAt: FIXED_NOW, views: 3, likes: 1 }]);
      expect(f.callsTo("GET", `${API}/videos`)[0]?.url.searchParams.get("part")).toBe("statistics");
    });

    it("says the sign-in expired on a 401", async () => {
      const f = fakeFetch().on("GET", `${API}/channels`, () => googleError(401, "authError"));
      expect((await rejection(listPosts(f, 30))).code).toBe("auth_expired");
    });
  });

  describe("comments", () => {
    const THREADS = "https://www.googleapis.com/youtube/v3/commentThreads";
    const thread = (id: string, text: string, extra: Record<string, unknown> = {}, videoId: string | null = "vid1") => ({
      id: `t-${id}`,
      snippet: { ...(videoId ? { videoId } : {}), topLevelComment: { id, snippet: { textDisplay: text, ...extra } } },
    });

    describe("leaving a comment", () => {
      const comment = (f: FakeFetch, text: string) => {
        const post = adapter(f).commentOnPost;
        if (!post) throw new Error("this adapter cannot comment");
        return post(context, request().account, "vid1", text);
      };

      it("posts a top-level comment on the video and returns its link", async () => {
        const f = fakeFetch().on("POST", THREADS, () => json({ id: "t-1", snippet: { topLevelComment: { id: "c-new" } } }));
        expect(adapter(f).commentScope).toBe("https://www.googleapis.com/auth/youtube.force-ssl");
        await expect(comment(f, "  More here: https://example.com  ")).resolves.toEqual({
          remoteCommentId: "c-new",
          url: "https://www.youtube.com/watch?v=vid1&lc=c-new",
        });
        const [call] = f.callsTo("POST", THREADS);
        expect(call?.url.searchParams.get("part")).toBe("snippet");
        expect(call?.headers.get("authorization")).toBe("Bearer ya29.a");
        expect(call?.json()).toEqual({
          snippet: { videoId: "vid1", topLevelComment: { snippet: { textOriginal: "More here: https://example.com" } } },
        });
      });

      it("refuses an empty or oversized comment without asking YouTube", async () => {
        const f = fakeFetch();
        expect((await rejection(comment(f, "   "))).code).toBe("validation_failed");
        expect((await rejection(comment(f, "x".repeat(10_001)))).code).toBe("validation_failed");
        expect(f.calls).toHaveLength(0);
      });

      it("says the permission is missing when YouTube forbids it", async () => {
        const f = fakeFetch().on("POST", THREADS, () => googleError(403, "forbidden"));
        expect((await rejection(comment(f, "hi"))).code).toBe("permission_missing");
      });

      it("never calls a server error safe to retry: the comment may be live", async () => {
        const f = fakeFetch().on("POST", THREADS, () => googleError(503, "backendError"));
        expect((await rejection(comment(f, "hi"))).code).toBe("outcome_unknown");
        expect(f.callsTo("POST", THREADS)).toHaveLength(1);
      });
    });

    it("names the permission comments need", () => {
      expect(adapter(fakeFetch()).commentsScope).toBe("https://www.googleapis.com/auth/youtube.force-ssl");
    });

    it("lists other people's newest comments as plain text, without who wrote them", async () => {
      const f = fakeFetch().on("GET", THREADS, () =>
        json({
          items: [
            thread("c1", " Love this! ", { likeCount: 3, publishedAt: "2026-12-10T08:00:00Z", authorDisplayName: "Sam", authorChannelId: { value: "UC9" } }),
            thread("c2", "Thanks all", { authorChannelId: { value: "UC1" } }),
            thread("c3", "   "),
            thread("c4", "On the channel page", { publishedAt: "not a date" }, null),
            { id: "broken" },
          ],
        }),
      );
      expect(await listComments(f, 50)).toEqual([
        { remoteCommentId: "c1", text: "Love this!", remotePostId: "vid1", likes: 3, publishedAt: new Date("2026-12-10T08:00:00Z") },
        { remoteCommentId: "c4", text: "On the channel page" },
      ]);
      const query = f.callsTo("GET", THREADS)[0]?.url.searchParams;
      expect(query?.get("allThreadsRelatedToChannelId")).toBe("UC1");
      expect(query?.get("part")).toBe("snippet");
      expect(query?.get("order")).toBe("time");
      expect(query?.get("textFormat")).toBe("plainText");
      expect(query?.get("maxResults")).toBe("50");
    });

    it("follows pages until it has enough, and never asks for more than the limit", async () => {
      const f = fakeFetch()
        .on("GET", THREADS, () => json({ items: Array.from({ length: 100 }, (_, i) => thread(`a${i}`, `first ${i}`)), nextPageToken: "p2" }), 1)
        .on("GET", THREADS, () => json({ items: Array.from({ length: 20 }, (_, i) => thread(`b${i}`, `second ${i}`)), nextPageToken: "p3" }));
      const comments = await listComments(f, 120);
      expect(comments).toHaveLength(120);
      const calls = f.callsTo("GET", THREADS);
      expect(calls).toHaveLength(2);
      expect(calls[1]?.url.searchParams.get("pageToken")).toBe("p2");
      expect(calls[1]?.url.searchParams.get("maxResults")).toBe("20");
    });

    it("gives an empty list when the channel has comments turned off", async () => {
      const f = fakeFetch().on("GET", THREADS, () => googleError(403, "commentsDisabled"));
      expect(await listComments(f, 50)).toEqual([]);
    });

    it("says the permission is missing when Google refuses for that reason", async () => {
      const f = fakeFetch().on("GET", THREADS, () => googleError(403, "insufficientPermissions"));
      expect((await rejection(listComments(f, 50))).code).toBe("permission_missing");
    });
  });
});

describe("YouTube public search", () => {
  const API = "https://www.googleapis.com/youtube/v3";
  function search(f: FakeFetch, limit = 25) {
    const run = adapter(f).searchPosts;
    if (!run) throw new Error("this adapter cannot search");
    return run(context, { terms: "resume tips", publishedAfter: new Date("2026-11-17T00:00:00Z"), limit });
  }

  it("finds recent videos, most viewed first, with each channel's subscribers", async () => {
    const f = fakeFetch()
      .on("GET", `${API}/search`, () =>
        json({ items: [{ id: { kind: "youtube#video", videoId: "v1" } }, { id: { videoId: "v2" } }, { id: { videoId: "v1" } }, { id: { channelId: "UCx" } }] }),
      )
      .on("GET", `${API}/videos`, () =>
        json({
          items: [
            { id: "v1", snippet: { title: "Small", channelId: "UCa", channelTitle: "A", publishedAt: "2026-12-01T10:00:00Z" }, statistics: { viewCount: "500" } },
            { id: "v2", snippet: { title: "Big", channelId: "UCb", channelTitle: "B", publishedAt: "2026-12-05T10:00:00Z" }, statistics: { viewCount: "90000", likeCount: "700" } },
          ],
        }),
      )
      .on("GET", `${API}/channels`, () =>
        json({ items: [{ id: "UCa", statistics: { subscriberCount: "1000" } }, { id: "UCb", statistics: { subscriberCount: "5", hiddenSubscriberCount: true } }] }),
      );
    const posts = await search(f);

    expect(posts).toEqual([
      {
        remotePostId: "v2",
        title: "Big",
        url: "https://www.youtube.com/watch?v=v2",
        publishedAt: new Date("2026-12-05T10:00:00Z"),
        metrics: { remotePostId: "v2", fetchedAt: FIXED_NOW, views: 90000, likes: 700 },
        authorId: "UCb",
        authorName: "B",
      },
      {
        remotePostId: "v1",
        title: "Small",
        url: "https://www.youtube.com/watch?v=v1",
        publishedAt: new Date("2026-12-01T10:00:00Z"),
        metrics: { remotePostId: "v1", fetchedAt: FIXED_NOW, views: 500 },
        authorId: "UCa",
        authorName: "A",
        authorFollowers: 1000,
      },
    ]);
    const asked = f.callsTo("GET", `${API}/search`);
    expect(asked).toHaveLength(1);
    const params = asked[0]?.url.searchParams;
    expect(params?.get("q")).toBe("resume tips");
    expect(params?.get("type")).toBe("video");
    expect(params?.get("order")).toBe("viewCount");
    expect(params?.get("publishedAfter")).toBe("2026-11-17T00:00:00.000Z");
    expect(params?.get("maxResults")).toBe("25");
    expect(f.callsTo("GET", `${API}/videos`)[0]?.url.searchParams.get("id")).toBe("v1,v2");
    expect(f.callsTo("GET", `${API}/channels`)[0]?.url.searchParams.get("id")).toBe("UCa,UCb");
  });

  it("asks for at most 50 results and stops after an empty search", async () => {
    const f = fakeFetch().on("GET", `${API}/search`, () => json({ items: [] }));
    expect(await search(f, 400)).toEqual([]);
    expect(f.callsTo("GET", `${API}/search`)[0]?.url.searchParams.get("maxResults")).toBe("50");
    expect(f.callsTo("GET", `${API}/videos`)).toHaveLength(0);
  });

  it("reports a used-up quota as rate limited", async () => {
    const f = fakeFetch().on("GET", `${API}/search`, () => googleError(403, "quotaExceeded"));
    expect((await rejection(search(f))).code).toBe("rate_limited");
  });
});
