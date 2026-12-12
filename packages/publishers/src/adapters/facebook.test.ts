import { describe, expect, it } from "vitest";
import { PublisherError, type AdapterContext, type MediaAsset, type PublishRequest } from "../index";
import { createFacebookAdapter } from "./facebook";
import { FIXED_NOW, fakeFetch, json, type FakeFetch } from "./fake-fetch.test-util";

const GRAPH = "https://graph.facebook.com/v27.0";
const PAGE = "422575694827569";
const context: AdapterContext = { tokens: { accessToken: "EAA.user", scopes: [] } };
const photo: MediaAsset = { id: "m1", kind: "image", mimeType: "image/png", sizeBytes: 500_000, url: "https://storage.test/signed/a.png" };
const video: MediaAsset = { id: "m2", kind: "video", mimeType: "video/mp4", sizeBytes: 9_000_000, url: "https://storage.test/signed/v.mp4" };

function adapter(f: FakeFetch) {
  return createFacebookAdapter({ clientId: "fbid", clientSecret: "fbsec", fetch: f.fetch, now: () => FIXED_NOW });
}

/** A fake Graph where the login manages one Page it can post to. */
function withPage(tasks: string[] = ["ANALYZE", "CREATE_CONTENT", "MANAGE"]): FakeFetch {
  return fakeFetch().on("GET", `${GRAPH}/me/accounts`, () =>
    json({ data: [{ id: PAGE, name: "HyperVivid Studios", access_token: "EAA.page", tasks }], paging: { cursors: { before: "b", after: "a" } } }),
  );
}

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    account: { network: "facebook", kind: "page", remoteId: PAGE, displayName: "HyperVivid Studios" },
    format: "text",
    caption: "Hello from Amplivid",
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

const graphFailure = (code: number, message: string, status = 400) => json({ error: { message, type: "OAuthException", code, fbtrace_id: "t" } }, { status });

describe("Facebook auth", () => {
  it("builds the login dialog URL", () => {
    const url = adapter(fakeFetch()).getAuthorizationUrl({ redirectUri: "https://app.test/cb", state: "s1" });
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(url.searchParams.get("scope")).toBe("pages_show_list,pages_read_engagement,pages_manage_posts");
    expect(url.searchParams.get("client_id")).toBe("fbid");
    expect(url.searchParams.get("state")).toBe("s1");
  });

  it("exchanges the code, gets a long-lived token and reads the granted permissions", async () => {
    const f = fakeFetch()
      .on("GET", (url) => url.pathname.endsWith("/oauth/access_token") && url.searchParams.has("code"), () =>
        json({ access_token: "short", token_type: "bearer", expires_in: 5000 }),
      )
      .on("GET", (url) => url.searchParams.get("grant_type") === "fb_exchange_token", () =>
        json({ access_token: "long", token_type: "bearer", expires_in: 5183944 }),
      )
      .on("GET", `${GRAPH}/me/permissions`, () =>
        json({ data: [{ permission: "pages_show_list", status: "granted" }, { permission: "pages_manage_posts", status: "granted" }, { permission: "email", status: "declined" }] }),
      );
    const tokens = await adapter(f).exchangeCode({ code: "c", redirectUri: "https://app.test/cb" });
    const expiresAt = new Date(FIXED_NOW.getTime() + 5183944_000);
    expect(tokens).toEqual({ accessToken: "long", refreshToken: "long", expiresAt, refreshExpiresAt: expiresAt, scopes: ["pages_show_list", "pages_manage_posts"] });
    expect(f.calls[0]?.url.searchParams.get("client_secret")).toBe("fbsec");
    expect(f.calls[0]?.url.searchParams.get("redirect_uri")).toBe("https://app.test/cb");
    expect(f.calls[1]?.url.searchParams.get("fb_exchange_token")).toBe("short");
  });

  it("refuses a login that declined posting", async () => {
    const f = fakeFetch()
      .on("GET", (url) => url.pathname.endsWith("/oauth/access_token"), () => json({ access_token: "t", expires_in: 100 }))
      .on("GET", `${GRAPH}/me/permissions`, () => json({ data: [{ permission: "pages_show_list", status: "granted" }, { permission: "pages_manage_posts", status: "declined" }] }));
    expect((await rejection(adapter(f).exchangeCode({ code: "c", redirectUri: "https://app.test/cb" }))).code).toBe("permission_missing");
  });

  it("asks for a reconnect when the code or token is no longer accepted", async () => {
    const f = fakeFetch().on("GET", (url) => url.pathname.endsWith("/oauth/access_token"), () => graphFailure(100, "This authorization code has expired."));
    expect((await rejection(adapter(f).exchangeCode({ code: "c", redirectUri: "https://app.test/cb" }))).code).toBe("auth_expired");
    expect((await rejection(adapter(f).refreshTokens({ accessToken: "old", refreshToken: "old", scopes: [] }))).code).toBe("auth_expired");
  });

  it("lists the Pages the login can post to, across pages of results, without their tokens", async () => {
    const f = fakeFetch()
      .on("GET", (url) => url.pathname.endsWith("/me/accounts") && url.searchParams.get("after") === "c2", () =>
        json({ data: [{ id: "300", name: "Third", access_token: "p3", tasks: ["CREATE_CONTENT"] }], paging: { cursors: { after: "c3" } } }),
      )
      .on("GET", `${GRAPH}/me/accounts`, () =>
        json({
          data: [
            { id: "100", name: "First", access_token: "p1", tasks: ["CREATE_CONTENT", "MANAGE"] },
            { id: "200", name: "Read only", access_token: "p2", tasks: ["ANALYZE"] },
          ],
          paging: { cursors: { after: "c2" }, next: "https://graph.facebook.com/next" },
        }),
      );
    const accounts = await adapter(f).listAccounts(context);
    expect(accounts).toEqual([
      { network: "facebook", kind: "page", remoteId: "100", displayName: "First" },
      { network: "facebook", kind: "page", remoteId: "300", displayName: "Third" },
    ]);
    expect(f.calls).toHaveLength(2);
    expect(f.calls.every((c) => c.url.origin === "https://graph.facebook.com" && c.url.pathname === "/v27.0/me/accounts")).toBe(true);
  });
});

describe("Facebook publish", () => {
  it("posts text to the Page feed with the Page's own token", async () => {
    const f = withPage().on("POST", `${GRAPH}/${PAGE}/feed`, () => json({ id: `${PAGE}_917077345377399` }));
    const result = await adapter(f).publish(context, request());
    expect(result).toEqual({
      status: "published",
      remotePostId: `${PAGE}_917077345377399`,
      url: `https://www.facebook.com/${PAGE}_917077345377399`,
      publishedAt: FIXED_NOW,
    });
    const post = f.callsTo("POST", `${GRAPH}/${PAGE}/feed`)[0];
    expect(post?.form.get("message")).toBe("Hello from Amplivid");
    expect(post?.form.get("access_token")).toBe("EAA.page");
    expect(post?.form.get("link")).toBeNull();
    expect(post?.url.search).toBe("");
  });

  it("posts a link", async () => {
    const f = withPage().on("POST", `${GRAPH}/${PAGE}/feed`, () => json({ id: `${PAGE}_1` }));
    await adapter(f).publish(context, request({ format: "link", link: "https://amplivid.com" }));
    expect(f.callsTo("POST", `${GRAPH}/${PAGE}/feed`)[0]?.form.get("link")).toBe("https://amplivid.com");
  });

  it("posts a photo by URL and reports the Page post id", async () => {
    const f = withPage().on("POST", `${GRAPH}/${PAGE}/photos`, () => json({ id: "1002088839996", post_id: `${PAGE}_555` }));
    const result = await adapter(f).publish(context, request({ format: "image", media: [photo] }));
    expect(result).toMatchObject({ status: "published", remotePostId: `${PAGE}_555` });
    const call = f.callsTo("POST", `${GRAPH}/${PAGE}/photos`)[0];
    expect(call?.form.get("url")).toBe(photo.url);
    expect(call?.form.get("caption")).toBe("Hello from Amplivid");
  });

  it("posts several photos: each uploaded unpublished, then attached to one feed post", async () => {
    let next = 1;
    const f = withPage()
      .on("POST", `${GRAPH}/${PAGE}/photos`, () => json({ id: `100${next++}` }))
      .on("POST", `${GRAPH}/${PAGE}/feed`, () => json({ id: `${PAGE}_777` }));
    const result = await adapter(f).publish(context, request({ format: "carousel", media: [photo, { ...photo, id: "m9" }] }));
    expect(result).toMatchObject({ status: "published", remotePostId: `${PAGE}_777` });
    const uploads = f.callsTo("POST", `${GRAPH}/${PAGE}/photos`);
    expect(uploads.map((c) => c.form.get("published"))).toEqual(["false", "false"]);
    const post = f.callsTo("POST", `${GRAPH}/${PAGE}/feed`)[0];
    expect(post?.form.get("attached_media[0]")).toBe('{"media_fbid":"1001"}');
    expect(post?.form.get("attached_media[1]")).toBe('{"media_fbid":"1002"}');
  });

  it("posts a video by URL with a title", async () => {
    const f = withPage().on("POST", `${GRAPH}/${PAGE}/videos`, () => json({ id: "9001" }));
    const result = await adapter(f).publish(context, request({ format: "video", media: [video], title: " Launch " }));
    expect(result).toMatchObject({ status: "published", remotePostId: "9001" });
    const call = f.callsTo("POST", `${GRAPH}/${PAGE}/videos`)[0];
    expect(call?.form.get("file_url")).toBe(video.url);
    expect(call?.form.get("description")).toBe("Hello from Amplivid");
    expect(call?.form.get("title")).toBe("Launch");
  });

  it("stops when the login no longer manages the Page, or cannot create content on it", async () => {
    const gone = fakeFetch().on("GET", `${GRAPH}/me/accounts`, () => json({ data: [] }));
    expect((await rejection(adapter(gone).publish(context, request()))).code).toBe("permission_missing");
    const readOnly = withPage(["ANALYZE"]);
    expect((await rejection(adapter(readOnly).publish(context, request()))).code).toBe("permission_missing");
    expect(readOnly.callsTo("POST", GRAPH)).toHaveLength(0);
  });

  it("does not retry when the post call gets no clear answer", async () => {
    const f = withPage().on("POST", `${GRAPH}/${PAGE}/feed`, () => new Response("oops", { status: 500 }));
    const error = await rejection(adapter(f).publish(context, request()));
    expect(error.code).toBe("outcome_unknown");
    expect(error.retryable).toBe(false);
  });

  it("maps Graph errors: expired token, rate limit, duplicate, unreachable video", async () => {
    const attempt = async (edge: string, response: () => Response, overrides: Partial<PublishRequest> = {}) => {
      const f = withPage().on("POST", `${GRAPH}/${PAGE}/${edge}`, response);
      return rejection(adapter(f).publish(context, request(overrides)));
    };
    expect((await attempt("feed", () => graphFailure(190, "Invalid OAuth 2.0 Access Token"))).code).toBe("auth_expired");
    expect((await attempt("feed", () => graphFailure(80001, "There have been too many calls to this Page account."))).code).toBe("rate_limited");
    expect((await attempt("feed", () => graphFailure(506, "Duplicate status message"))).code).toBe("duplicate");
    expect((await attempt("feed", () => graphFailure(200, "Permissions error", 403))).code).toBe("permission_missing");
    expect((await attempt("videos", () => graphFailure(389, "Unable to fetch video file from URL."), { format: "video", media: [video] })).code).toBe("media_rejected");
  });
});

describe("Facebook validate", () => {
  const validate = (overrides: Partial<PublishRequest>) => (adapter(fakeFetch()).validate?.(request(overrides)) ?? []).map((i) => i.code);

  it("accepts text, a photo, several photos and a video", () => {
    expect(validate({})).toEqual([]);
    expect(validate({ format: "image", media: [photo] })).toEqual([]);
    expect(validate({ format: "carousel", media: [photo, photo] })).toEqual([]);
    expect(validate({ format: "video", media: [video] })).toEqual([]);
  });

  it("flags empty text, a link post without a link, and media on a text post", () => {
    expect(validate({ caption: "  " })).toEqual(["invalid_option"]);
    expect(validate({ format: "link" })).toEqual(["invalid_option"]);
    expect(validate({ media: [photo] })).toEqual(["too_many_media"]);
  });

  it("checks photo type and size, and keeps multi-photo posts to photos", () => {
    expect(validate({ format: "image", media: [{ ...photo, mimeType: "image/webp" }] })).toEqual(["media_kind_mismatch"]);
    expect(validate({ format: "image", media: [{ ...photo, sizeBytes: 11 * 1024 * 1024 }] })).toEqual(["invalid_option"]);
    expect(validate({ format: "carousel", media: [photo, video] })).toEqual(["media_kind_mismatch"]);
    expect(validate({ format: "carousel", media: [photo] })).toEqual(["media_missing"]);
  });
});
