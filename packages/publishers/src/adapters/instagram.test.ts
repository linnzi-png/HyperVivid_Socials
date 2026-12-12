import { describe, expect, it } from "vitest";
import { PublisherError, type AdapterContext, type MediaAsset, type PublishRequest } from "../index";
import { createInstagramAdapter } from "./instagram";
import { FIXED_NOW, fakeFetch, json, type FakeFetch } from "./fake-fetch.test-util";

const GRAPH = "https://graph.facebook.com/v27.0";
const USER = "17841400000000001";
const context: AdapterContext = { tokens: { accessToken: "EAA.tok", scopes: [] } };
const jpeg: MediaAsset = { id: "m1", kind: "image", mimeType: "image/jpeg", sizeBytes: 500_000, url: "https://storage.test/signed/a.jpg", width: 1080, height: 1350 };
const reel: MediaAsset = { id: "m2", kind: "video", mimeType: "video/mp4", sizeBytes: 9_000_000, url: "https://storage.test/signed/v.mp4", durationSeconds: 20 };

function adapter(f: FakeFetch) {
  return createInstagramAdapter({ clientId: "appid", clientSecret: "appsec", configId: "cfg1", fetch: f.fetch, now: () => FIXED_NOW });
}

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    account: { network: "instagram", kind: "business", remoteId: USER, displayName: "Studio" },
    format: "image",
    caption: "Launch day #amplivid",
    media: [jpeg],
    visibility: "public",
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

const graphFailure = (code: number, message: string, extra: Record<string, unknown> = {}, status = 400) =>
  json({ error: { message, type: "OAuthException", code, fbtrace_id: "t", ...extra } }, { status });

describe("Instagram auth", () => {
  it("builds the Facebook Login for Business URL with the configuration id and no scope list", () => {
    const url = adapter(fakeFetch()).getAuthorizationUrl({ redirectUri: "https://app.test/cb", state: "s1" });
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/dialog/oauth");
    expect(url.searchParams.get("client_id")).toBe("appid");
    expect(url.searchParams.get("config_id")).toBe("cfg1");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.test/cb");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("override_default_response_type")).toBe("true");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.has("scope")).toBe(false);
  });

  it("exchanges the code for a token that does not expire", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/oauth/access_token`, () => json({ access_token: "suat", token_type: "bearer" }));
    const tokens = await adapter(f).exchangeCode({ code: "abc", redirectUri: "https://app.test/cb" });
    expect(tokens).toEqual({ accessToken: "suat", scopes: ["instagram_basic", "instagram_content_publish"] });
    const sent = f.calls[0]?.url.searchParams;
    expect(sent?.get("client_id")).toBe("appid");
    expect(sent?.get("client_secret")).toBe("appsec");
    expect(sent?.get("code")).toBe("abc");
    expect(sent?.has("redirect_uri")).toBe(false);
  });

  it("keeps the expiry when the configuration issues expiring tokens", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/oauth/access_token`, () => json({ access_token: "suat", expires_in: 5184000 }));
    const tokens = await adapter(f).exchangeCode({ code: "abc", redirectUri: "https://app.test/cb" });
    expect(tokens.expiresAt).toEqual(new Date(FIXED_NOW.getTime() + 5184000_000));
    expect(tokens.refreshToken).toBeUndefined();
  });

  it("reports a refused code exchange", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/oauth/access_token`, () => graphFailure(100, "This authorization code has been used."));
    const error = await rejection(adapter(f).exchangeCode({ code: "abc", redirectUri: "https://app.test/cb" }));
    expect(error.message).toContain("authorization code has been used");
  });

  it("cannot refresh: an expired connection has to be made again", async () => {
    const f = fakeFetch();
    expect((await rejection(adapter(f).refreshTokens({ accessToken: "old", scopes: [] }))).code).toBe("auth_expired");
    expect(f.calls).toHaveLength(0);
  });

  it("lists every Instagram account the person shared", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/me/assigned_instagram_accounts`, () =>
      json({
        data: [
          { id: USER, username: "studio", name: "Studio", profile_picture_url: "https://cdn.test/p.jpg" },
          { id: "17841400000000002", username: "second" },
          { username: "no-id" },
        ],
        paging: { cursors: { before: "a", after: "b" } },
      }),
    );
    expect(await adapter(f).listAccounts(context)).toEqual([
      { network: "instagram", kind: "business", remoteId: USER, displayName: "Studio", handle: "studio", avatarUrl: "https://cdn.test/p.jpg" },
      { network: "instagram", kind: "business", remoteId: "17841400000000002", displayName: "second", handle: "second" },
    ]);
    expect(f.calls[0]?.url.searchParams.get("access_token")).toBe("EAA.tok");
  });

  it("reads every page of shared accounts", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/me/assigned_instagram_accounts`, (call) =>
      call.url.searchParams.get("after") === "b"
        ? json({ data: [{ id: "17841400000000002", username: "second" }], paging: { cursors: { before: "b", after: "c" } } })
        : json({
            data: [{ id: USER, username: "studio" }],
            paging: { cursors: { before: "a", after: "b" }, next: "https://elsewhere.test/next" },
          }),
    );
    const accounts = await adapter(f).listAccounts(context);
    expect(accounts.map((a) => a.remoteId)).toEqual([USER, "17841400000000002"]);
    expect(f.calls).toHaveLength(2);
    expect(f.calls.every((c) => c.url.origin === "https://graph.facebook.com")).toBe(true);
  });

  it("lists nothing when no account was shared", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/me/assigned_instagram_accounts`, () => json({ data: [] }));
    expect(await adapter(f).listAccounts(context)).toEqual([]);
  });

  it("has no revoke call", () => {
    expect(adapter(fakeFetch()).revoke).toBeUndefined();
  });
});

describe("Instagram publish", () => {
  it("posts a photo: container, status check, publish, permalink", async () => {
    const f = fakeFetch()
      .on("POST", `${GRAPH}/${USER}/media_publish`, () => json({ id: "18000000000000002" }))
      .on("POST", `${GRAPH}/${USER}/media`, () => json({ id: "17900000000000001" }))
      .on("GET", `${GRAPH}/17900000000000001`, () => json({ status_code: "FINISHED", id: "17900000000000001" }))
      .on("GET", `${GRAPH}/18000000000000002`, () => json({ permalink: "https://www.instagram.com/p/abc/", id: "18000000000000002" }));
    const result = await adapter(f).publish(context, request({ media: [{ ...jpeg, altText: "A desk" }] }));
    expect(result).toEqual({ status: "published", remotePostId: "18000000000000002", url: "https://www.instagram.com/p/abc/", publishedAt: FIXED_NOW });

    const create = f.callsTo("POST", `${GRAPH}/${USER}/media`)[0];
    expect(create?.form.get("image_url")).toBe(jpeg.url);
    expect(create?.form.get("caption")).toBe("Launch day #amplivid");
    expect(create?.form.get("alt_text")).toBe("A desk");
    expect(create?.form.get("access_token")).toBe("EAA.tok");
    expect(create?.url.search).toBe("");
    expect(f.callsTo("POST", `${GRAPH}/${USER}/media_publish`)[0]?.form.get("creation_id")).toBe("17900000000000001");
  });

  it("posts a Reel in two steps: processing first, published once Instagram has finished", async () => {
    let status = "IN_PROGRESS";
    const f = fakeFetch()
      .on("POST", `${GRAPH}/${USER}/media_publish`, () => json({ id: "18000000000000009" }))
      .on("POST", `${GRAPH}/${USER}/media`, () => json({ id: "17900000000000005" }))
      .on("GET", `${GRAPH}/17900000000000005`, () => json({ status_code: status }))
      .on("GET", `${GRAPH}/18000000000000009`, () => json({ error: { message: "nope", code: 100 } }, { status: 400 }));
    const a = adapter(f);

    const started = await a.publish(context, request({ format: "short_video", media: [reel] }));
    expect(started).toEqual({ status: "processing", remotePublishId: `${USER}:17900000000000005`, checkAfterMs: 15_000 });
    const create = f.calls[0];
    expect(create?.form.get("media_type")).toBe("REELS");
    expect(create?.form.get("video_url")).toBe(reel.url);
    expect(create?.form.get("share_to_feed")).toBe("true");

    expect(await a.getPublishStatus(context, `${USER}:17900000000000005`)).toMatchObject({ status: "processing" });
    expect(f.callsTo("POST", `${GRAPH}/${USER}/media_publish`)).toHaveLength(0);

    status = "FINISHED";
    // The permalink lookup fails here; the post is still reported as live.
    expect(await a.getPublishStatus(context, `${USER}:17900000000000005`)).toEqual({
      status: "published",
      remotePostId: "18000000000000009",
      publishedAt: FIXED_NOW,
    });
  });

  it("posts a carousel: one container per image, then the parent", async () => {
    let next = 1;
    const f = fakeFetch()
      .on("POST", `${GRAPH}/${USER}/media_publish`, () => json({ id: "18000000000000003" }))
      .on("POST", `${GRAPH}/${USER}/media`, () => json({ id: `1790000000000000${next++}` }))
      .on("GET", `${GRAPH}/17900000000000003`, () => json({ status_code: "FINISHED" }))
      .on("GET", `${GRAPH}/18000000000000003`, () => json({ permalink: "https://www.instagram.com/p/car/" }));
    const result = await adapter(f).publish(context, request({ format: "carousel", media: [jpeg, { ...jpeg, id: "m3", url: "https://storage.test/signed/b.jpg" }] }));
    expect(result).toMatchObject({ status: "published", remotePostId: "18000000000000003" });
    const creates = f.callsTo("POST", `${GRAPH}/${USER}/media`).filter((c) => !c.url.pathname.endsWith("media_publish"));
    expect(creates).toHaveLength(3);
    expect(creates[0]?.form.get("is_carousel_item")).toBe("true");
    expect(creates[0]?.form.get("caption")).toBeNull();
    expect(creates[2]?.form.get("media_type")).toBe("CAROUSEL");
    expect(creates[2]?.form.get("children")).toBe("17900000000000001,17900000000000002");
    expect(creates[2]?.form.get("caption")).toBe("Launch day #amplivid");
  });

  it("reports rejected media when the container ends in ERROR, and never publishes", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/17900000000000005`, () => json({ status_code: "ERROR", status: "Error: 2207026" }));
    const error = await rejection(adapter(f).getPublishStatus(context, `${USER}:17900000000000005`));
    expect(error.code).toBe("media_rejected");
    expect(error.message).toContain("2207026");
    expect(f.calls).toHaveLength(1);
  });

  it("treats a container that is already PUBLISHED as live instead of publishing twice", async () => {
    const f = fakeFetch().on("GET", `${GRAPH}/17900000000000005`, () => json({ status_code: "PUBLISHED" }));
    expect(await adapter(f).getPublishStatus(context, `${USER}:17900000000000005`)).toMatchObject({ status: "published", remotePostId: "17900000000000005" });
    expect(f.callsTo("POST", GRAPH)).toHaveLength(0);
  });

  it("does not retry when the publish call gets no clear answer", async () => {
    const f = fakeFetch()
      .on("GET", `${GRAPH}/17900000000000005`, () => json({ status_code: "FINISHED" }))
      .on("POST", `${GRAPH}/${USER}/media_publish`, () => new Response("bad gateway", { status: 502 }));
    const error = await rejection(adapter(f).getPublishStatus(context, `${USER}:17900000000000005`));
    expect(error.code).toBe("outcome_unknown");
    expect(error.retryable).toBe(false);
  });

  it("maps Graph errors: expired token, daily limit, bad media", async () => {
    const attempt = async (response: () => Response) => {
      const f = fakeFetch().on("POST", `${GRAPH}/${USER}/media`, response);
      return rejection(adapter(f).publish(context, request()));
    };
    expect((await attempt(() => graphFailure(190, "Error validating access token"))).code).toBe("auth_expired");
    const limit = await attempt(() => graphFailure(9, "Application request limit reached", { error_subcode: 2207042 }));
    expect(limit.code).toBe("rate_limited");
    expect(limit.remoteCode).toBe("9/2207042");
    const media = await attempt(() => graphFailure(36000, "The image is too large", { error_subcode: 2207004, error_user_msg: "The image size is too large." }));
    expect(media.code).toBe("media_rejected");
    expect(media.message).toContain("The image size is too large.");
  });

  it("rejects a publish id it did not make", async () => {
    const f = fakeFetch();
    expect((await rejection(adapter(f).getPublishStatus(context, "../me:1"))).code).toBe("unknown");
    expect(f.calls).toHaveLength(0);
  });
});

describe("Instagram validate", () => {
  const validate = (overrides: Partial<PublishRequest>) => (adapter(fakeFetch()).validate?.(request(overrides)) ?? []).map((i) => i.message);

  it("accepts a JPEG photo, a Reel and a two-image carousel", () => {
    expect(validate({})).toEqual([]);
    expect(validate({ format: "short_video", media: [reel] })).toEqual([]);
    expect(validate({ format: "carousel", media: [jpeg, jpeg] })).toEqual([]);
  });

  it("wants JPEG images within Instagram's size and shape limits", () => {
    expect(validate({ media: [{ ...jpeg, mimeType: "image/png" }] })).toEqual(["Instagram accepts JPEG images only."]);
    expect(validate({ media: [{ ...jpeg, sizeBytes: 9 * 1024 * 1024 }] })).toEqual(["Instagram images can be 8 MB at most."]);
    expect(validate({ media: [{ ...jpeg, width: 1080, height: 1920 }] })).toHaveLength(1);
  });

  it("limits Reels by type, size and length", () => {
    expect(validate({ format: "short_video", media: [{ ...reel, mimeType: "video/webm" }] })).toHaveLength(1);
    expect(validate({ format: "short_video", media: [{ ...reel, sizeBytes: 301 * 1024 * 1024 }] })).toHaveLength(1);
    expect(validate({ format: "short_video", media: [{ ...reel, durationSeconds: 2 }] })).toHaveLength(1);
  });

  it("keeps carousels to two or more images", () => {
    expect(validate({ format: "carousel", media: [jpeg] })).toHaveLength(1);
    expect(validate({ format: "carousel", media: [jpeg, reel] })).toHaveLength(1);
  });

  it("counts hashtags and mentions", () => {
    expect(validate({ caption: Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" ") })).toEqual(["Instagram allows 30 hashtags in a caption."]);
    expect(validate({ caption: Array.from({ length: 21 }, (_, i) => `@user${i}`).join(" ") })).toEqual(["Instagram allows 20 @mentions in a caption."]);
    expect(validate({ caption: "mail me at hi@amplivid.com" })).toEqual([]);
  });
});
