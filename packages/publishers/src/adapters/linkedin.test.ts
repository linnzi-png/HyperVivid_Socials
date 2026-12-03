import { describe, expect, it } from "vitest";
import { PublisherError, type AdapterContext, type PublishRequest } from "../index";
import { LINKEDIN_API_VERSION, createLinkedInAdapter, escapeLinkedInCommentary } from "./linkedin";
import { FIXED_NOW, fakeFetch, json, mediaResponse, type FakeFetch } from "./fake-fetch.test-util";

const IMAGE_URL = "https://storage.test/signed/i.png";
const DMS = "https://www.linkedin.com/dms-uploads/abc/feedshare-uploadedImage/0?ca=vector_feedshare";
const context: AdapterContext = { tokens: { accessToken: "AQ.tok", scopes: [] } };

function adapter(f: FakeFetch) {
  return createLinkedInAdapter({ clientId: "lid", clientSecret: "lsec", fetch: f.fetch, now: () => FIXED_NOW });
}

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    account: { network: "linkedin", kind: "personal", remoteId: "urn:li:person:782bbtaQ", displayName: "Me" },
    format: "text",
    caption: "Hello (world) #launch",
    media: [],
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

function created(urn: string) {
  return new Response(null, { status: 201, headers: { "x-restli-id": urn } });
}

describe("LinkedIn auth", () => {
  it("builds the authorization URL with space-separated scopes and state", () => {
    const url = adapter(fakeFetch()).getAuthorizationUrl({ redirectUri: "https://app.test/cb", state: "s1" });
    expect(url.origin + url.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(url.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("client_id")).toBe("lid");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("exchanges a code", async () => {
    const f = fakeFetch().on("POST", "https://www.linkedin.com/oauth/v2/accessToken", () =>
      json({ access_token: "AQ.new", expires_in: 5184000, scope: "openid,profile,w_member_social" }),
    );
    const tokens = await adapter(f).exchangeCode({ code: "c", redirectUri: "https://app.test/cb" });
    expect(tokens).toEqual({
      accessToken: "AQ.new",
      expiresAt: new Date(FIXED_NOW.getTime() + 5184000_000),
      scopes: ["openid", "profile", "w_member_social"],
    });
    expect(f.calls[0]?.form.get("client_secret")).toBe("lsec");
  });

  it("asks the user to reconnect when there is no refresh token", async () => {
    const f = fakeFetch();
    const error = await rejection(adapter(f).refreshTokens(context.tokens));
    expect(error.code).toBe("auth_expired");
    expect(f.calls).toHaveLength(0);
  });

  it("lists the member from OIDC userinfo as urn:li:person:{sub}", async () => {
    const f = fakeFetch().on("GET", "https://api.linkedin.com/v2/userinfo", () =>
      json({ sub: "782bbtaQ", name: "John Doe", picture: "https://media.test/p.jpg" }),
    );
    expect(await adapter(f).listAccounts(context)).toEqual([
      { network: "linkedin", kind: "personal", remoteId: "urn:li:person:782bbtaQ", displayName: "John Doe", avatarUrl: "https://media.test/p.jpg" },
    ]);
  });
});

describe("LinkedIn publish", () => {
  it("creates a text post with the versioned headers and returns the x-restli-id", async () => {
    const f = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () => created("urn:li:share:6844785523593134080"));
    const result = await adapter(f).publish(context, request());
    expect(result).toEqual({
      status: "published",
      remotePostId: "urn:li:share:6844785523593134080",
      url: "https://www.linkedin.com/feed/update/urn:li:share:6844785523593134080/",
      publishedAt: FIXED_NOW,
    });
    const call = f.calls[0];
    expect(call?.headers.get("linkedin-version")).toBe(LINKEDIN_API_VERSION);
    expect(call?.headers.get("x-restli-protocol-version")).toBe("2.0.0");
    expect(call?.headers.get("authorization")).toBe("Bearer AQ.tok");
    expect(call?.json()).toEqual({
      author: "urn:li:person:782bbtaQ",
      commentary: "Hello \\(world\\) #launch",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("uploads an image via initializeUpload + PUT, then posts it", async () => {
    const f = fakeFetch()
      .on("POST", "https://api.linkedin.com/rest/images?action=initializeUpload", () =>
        json({ value: { uploadUrlExpiresAt: 1, uploadUrl: DMS, image: "urn:li:image:C4E10AQ" } }),
      )
      .on("GET", IMAGE_URL, () => mediaResponse(2048, "image/png"))
      .on("PUT", "https://www.linkedin.com/dms-uploads/", () => new Response(null, { status: 201 }))
      .on("POST", "https://api.linkedin.com/rest/posts", () => created("urn:li:ugcPost:1"));
    const result = await adapter(f).publish(
      context,
      request({
        format: "image",
        visibility: "followers",
        media: [{ id: "i1", kind: "image", mimeType: "image/png", sizeBytes: 2048, url: IMAGE_URL, altText: "A chart" }],
      }),
    );
    expect(result).toMatchObject({ status: "published", remotePostId: "urn:li:ugcPost:1" });

    const init = f.callsTo("POST", "https://api.linkedin.com/rest/images")[0];
    expect(init?.json()).toEqual({ initializeUploadRequest: { owner: "urn:li:person:782bbtaQ" } });
    expect(init?.headers.get("linkedin-version")).toBe(LINKEDIN_API_VERSION);
    const put = f.callsTo("PUT", "https://www.linkedin.com/dms-uploads/")[0];
    expect(put?.body.length).toBe(2048);
    expect(put?.headers.get("authorization")).toBe("Bearer AQ.tok");
    const post = f.callsTo("POST", "https://api.linkedin.com/rest/posts")[0]?.json() as Record<string, unknown>;
    expect(post.visibility).toBe("CONNECTIONS");
    expect(post.content).toEqual({ media: { id: "urn:li:image:C4E10AQ", altText: "A chart" } });
  });

  it("validate() rejects formats beyond text/link/image and company pages", () => {
    const a = adapter(fakeFetch());
    const video = request({ format: "video", media: [{ id: "v", kind: "video", mimeType: "video/mp4", sizeBytes: 1, url: "x" }] });
    expect(a.validate?.(video).map((i) => i.code)).toEqual(["unsupported_format"]);
    expect(a.validate?.(video)[0]?.message).toMatch(/text, link and single-image/);
    expect(a.validate?.(request({ format: "carousel" })).map((i) => i.code)).toEqual(["unsupported_format"]);
    const org = request({ account: { network: "linkedin", kind: "organization", remoteId: "1", displayName: "Co" } });
    expect(a.validate?.(org).map((i) => i.code)).toEqual(["unsupported_account_kind"]);
  });

  it("refuses to publish an unsupported format without calling LinkedIn", async () => {
    const f = fakeFetch();
    expect((await rejection(adapter(f).publish(context, request({ format: "video" })))).code).toBe("validation_failed");
    expect(f.calls).toHaveLength(0);
  });

  it("returns published for a status check (posts are synchronous)", async () => {
    expect(await adapter(fakeFetch()).getPublishStatus(context, "urn:li:share:1")).toMatchObject({ status: "published", remotePostId: "urn:li:share:1" });
  });
});

describe("LinkedIn errors", () => {
  it("maps 401 to auth_expired", async () => {
    const f = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () =>
      json({ message: "Invalid access token", serviceErrorCode: 65600, status: 401 }, { status: 401 }),
    );
    expect((await rejection(adapter(f).publish(context, request()))).code).toBe("auth_expired");
  });

  it("maps 403 ACCESS_DENIED to permission_missing", async () => {
    const f = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () =>
      json({ message: "Not enough permissions", code: "ACCESS_DENIED", status: 403 }, { status: 403 }),
    );
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("permission_missing");
    expect(error.remoteCode).toBe("ACCESS_DENIED");
  });

  it("maps 429 with Retry-After to rate_limited", async () => {
    const f = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () =>
      json({ message: "Resource level throttle limit", status: 429 }, { status: 429, headers: { "Retry-After": "120" } }),
    );
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterMs).toBe(120_000);
  });

  it("maps 500 to network_unavailable", async () => {
    const f = fakeFetch().on("GET", "https://api.linkedin.com/v2/userinfo", () => new Response("oops", { status: 500 }));
    expect((await rejection(adapter(f).listAccounts(context))).code).toBe("network_unavailable");
  });

  it("never marks a lost or failed create-post answer as retryable, since the post may be live", async () => {
    const dropped = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () => {
      throw new TypeError("socket hang up");
    });
    const lost = await rejection(adapter(dropped).publish(context, request()));
    expect(lost.code).toBe("outcome_unknown");
    expect(lost.retryable).toBe(false);

    const gateway = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () => new Response("", { status: 504 }));
    expect((await rejection(adapter(gateway).publish(context, request()))).code).toBe("outcome_unknown");
  });

  it("maps a duplicate-content 422 to duplicate", async () => {
    const f = fakeFetch().on("POST", "https://api.linkedin.com/rest/posts", () =>
      json({ message: "Content is a duplicate of urn:li:share:1", status: 422 }, { status: 422 }),
    );
    expect((await rejection(adapter(f).publish(context, request()))).code).toBe("duplicate");
  });
});

describe("escapeLinkedInCommentary", () => {
  it("escapes reserved characters but keeps hashtags", () => {
    expect(escapeLinkedInCommentary("a_b *c* @d [e] {f} <g> ~h | \\ # #tag")).toBe(
      "a\\_b \\*c\\* \\@d \\[e\\] \\{f\\} \\<g\\> \\~h \\| \\\\ \\# #tag",
    );
  });
});
