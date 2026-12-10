/**
 * Facebook adapter: Facebook Login + the Pages API, posting to the Pages the
 * creator manages.
 *
 * Sources (checked 2026-12-10):
 * - https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
 * - https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
 * - https://developers.facebook.com/documentation/pages-api/getting-started.md
 * - https://developers.facebook.com/documentation/pages-api/posts
 * - https://developers.facebook.com/docs/graph-api/reference/page/photos/
 * - https://developers.facebook.com/docs/graph-api/reference/page/videos/
 *
 * Notes from the docs that shape this file:
 * - We keep the creator's long-lived *user* token (about 60 days) and ask
 *   /me/accounts for the Page's own token each time we post, so one login
 *   covers every Page and a Page removed from the login stops working at once.
 * - There is no refresh token. refreshTokens() exchanges the current token for
 *   a new long-lived one (grant_type=fb_exchange_token). The docs describe that
 *   call for short-lived tokens and do not say whether it extends a long-lived
 *   one, so this is unverified; if it fails the creator reconnects.
 * - Text, link, photo, multi-photo and video posts are made with one call each
 *   and are final when it answers; nothing is polled. Facebook goes on
 *   processing a video after it accepts it, and the reference page documents
 *   no status field, so a video counts as posted once accepted.
 * - Reels (/{page-id}/video_reels) are not on the pages read; a short video
 *   posts as a normal Page video for now.
 * - Photos and videos are fetched by Facebook from our signed storage URL.
 * - There is no revoke(): the only revoke call (DELETE /me/permissions, not on
 *   the pages read) removes the whole login, which would also cut off the
 *   creator's other connected Pages. Disconnecting deletes our copy of the token.
 * - The post link (facebook.com/{post-id}) is a long-standing pattern, not in these docs.
 */

import { CAPABILITIES } from "../capabilities";
import type {
  AdapterContext,
  AuthTokens,
  ConnectedAccount,
  PublishRequest,
  PublishResult,
  PublisherAdapter,
  ValidationIssue,
} from "../types";
import { META_GRAPH_VERSION, graphError, graphGet, graphPost, graphRecord, graphId, isGraphId } from "./meta";
import { createHttp, expiryFrom, fail, guard, isRecord, notBuiltYet, readJson, str, uncertainOutcome, type OAuthAppConfig } from "./shared";

export const FACEBOOK_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"] as const;

/** Try for a new 60-day token once this one is about 10 days old, whenever a Page next posts. */
export const FACEBOOK_REFRESH_MARGIN_MS = 50 * 24 * 60 * 60 * 1000;

const DIALOG_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;
const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const TOKEN_URL = `${GRAPH}/oauth/access_token`;

const MB = 1024 * 1024;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/bmp", "image/tiff"]);
const MAX_PAGES_OF_PAGES = 10;

interface Page {
  readonly id: string;
  readonly name: string;
  readonly accessToken: string | undefined;
  readonly canPost: boolean;
}

function validate(request: PublishRequest): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const text = request.format === "text" || request.format === "link";
  if (request.format === "text" && request.caption.trim() === "") {
    issues.push({ code: "invalid_option", field: "caption", message: "A Facebook text post needs some text." });
  }
  if (request.format === "link" && !request.link) {
    issues.push({ code: "invalid_option", field: "options", message: "A Facebook link post needs a link." });
  }
  if (text && request.media.length > 0) {
    issues.push({ code: "too_many_media", field: "media", message: `A Facebook ${request.format} post cannot carry media.` });
  }
  if (request.format === "carousel") {
    if (request.media.length < 2) {
      issues.push({ code: "media_missing", field: "media", message: "A Facebook multi-photo post needs at least 2 photos." });
    }
    if (request.media.some((m) => m.kind === "video")) {
      issues.push({ code: "media_kind_mismatch", field: "media", message: "A Facebook multi-photo post can hold photos only." });
    }
  }
  for (const item of request.media) {
    if (item.kind !== "image") continue;
    if (!PHOTO_TYPES.has(item.mimeType)) {
      issues.push({ code: "media_kind_mismatch", field: "media", message: "Facebook accepts JPEG, PNG, GIF, BMP and TIFF photos only." });
    }
    if (item.sizeBytes > 10 * MB) {
      issues.push({ code: "invalid_option", field: "media", message: "Facebook photos can be 10 MB at most." });
    }
  }
  return issues;
}

function postUrl(id: string): string {
  return `https://www.facebook.com/${id}`;
}

export function createFacebookAdapter(config: OAuthAppConfig): PublisherAdapter {
  const http = createHttp("facebook", config);

  async function userToken(params: Record<string, string>, what: string, previous?: AuthTokens): Promise<AuthTokens> {
    const response = await graphGet(http, TOKEN_URL, { client_id: config.clientId, client_secret: config.clientSecret, ...params });
    if (!response.ok) {
      const error = await graphError(http, response, what);
      // A code or token Facebook will not accept means the creator has to sign in again.
      throw error.code === "validation_failed" ? fail("facebook", "auth_expired", error.message, { remoteCode: error.remoteCode }) : error;
    }
    const body = await graphRecord(response);
    const accessToken = str(body.access_token);
    if (!accessToken) throw fail("facebook", "unknown", "Facebook returned no access token.");
    const expiresAt = expiryFrom(http.now(), body.expires_in);
    return {
      accessToken,
      refreshToken: accessToken,
      scopes: previous?.scopes ?? [],
      ...(expiresAt ? { expiresAt, refreshExpiresAt: expiresAt } : {}),
    };
  }

  /** Permissions the creator actually granted, or [] when Facebook does not say. */
  async function grantedScopes(accessToken: string): Promise<string[]> {
    const response = await graphGet(http, `${GRAPH}/me/permissions`, { access_token: accessToken });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return [];
    }
    const json = await readJson(response);
    const rows = isRecord(json) && Array.isArray(json.data) ? (json.data as unknown[]) : [];
    return rows.flatMap((row) => {
      const name = isRecord(row) && row.status === "granted" ? str(row.permission) : undefined;
      return name ? [name] : [];
    });
  }

  /** Every Page the login manages, with the Page's own access token. */
  async function pages(context: AdapterContext): Promise<Page[]> {
    const found: Page[] = [];
    let after: string | undefined;
    for (let i = 0; i < MAX_PAGES_OF_PAGES; i++) {
      const response = await graphGet(
        http,
        `${GRAPH}/me/accounts`,
        { fields: "id,name,access_token,tasks", limit: "100", after, access_token: context.tokens.accessToken },
        context.signal,
      );
      if (!response.ok) throw await graphError(http, response, "could not list your Pages");
      const json = await readJson(response);
      const body = isRecord(json) ? json : {};
      for (const row of Array.isArray(body.data) ? (body.data as unknown[]) : []) {
        if (!isRecord(row)) continue;
        const id = graphId(row.id);
        if (!id) continue;
        const tasks = Array.isArray(row.tasks) ? (row.tasks as unknown[]) : undefined;
        found.push({
          id,
          name: str(row.name) ?? "Facebook Page",
          accessToken: str(row.access_token),
          canPost: tasks === undefined || tasks.includes("CREATE_CONTENT"),
        });
      }
      const paging = isRecord(body.paging) ? body.paging : {};
      const next = isRecord(paging.cursors) ? str(paging.cursors.after) : undefined;
      if (!next || paging.next === undefined || next === after) break;
      after = next;
    }
    return found;
  }

  async function publish(context: AdapterContext, request: PublishRequest): Promise<PublishResult> {
    const issues = validate(request);
    if (issues.length > 0) throw fail("facebook", "validation_failed", `Facebook: ${issues.map((i) => i.message).join(" ")}`);
    const pageId = request.account.remoteId;
    if (!isGraphId(pageId)) throw fail("facebook", "unknown", "Facebook: the connected Page has no valid id. Reconnect it.");

    const page = (await pages(context)).find((p) => p.id === pageId);
    if (!page?.accessToken || !page.canPost) {
      throw fail(
        "facebook",
        "permission_missing",
        "Facebook: Amplivid can no longer post to this Page. Reconnect Facebook and choose the Page again.",
      );
    }
    const token = page.accessToken;
    const message = request.caption.length > 0 ? request.caption : undefined;

    /** The one call that makes the post live. */
    const goLive = async (edge: "feed" | "photos" | "videos", params: Record<string, string | undefined>): Promise<Record<string, unknown>> => {
      let response: Response;
      try {
        response = await graphPost(http, `${GRAPH}/${pageId}/${edge}`, { ...params, access_token: token }, context.signal);
      } catch (error) {
        throw uncertainOutcome(error);
      }
      if (!response.ok) throw uncertainOutcome(await graphError(http, response, "could not publish the post"));
      return graphRecord(response);
    };
    const done = (id: string | undefined): PublishResult => {
      if (!id) throw fail("facebook", "unknown", "Facebook published the post but returned no id.");
      return { status: "published", remotePostId: id, url: postUrl(id), publishedAt: http.now() };
    };

    const first = request.media[0];
    switch (request.format) {
      case "text":
      case "link":
        return done(graphId((await goLive("feed", { message, link: request.format === "link" ? request.link : undefined })).id));
      case "image": {
        if (!first) throw fail("facebook", "validation_failed", "Facebook needs a photo for this post.");
        const body = await goLive("photos", { url: first.url, caption: message });
        return done(graphId(body.post_id) ?? graphId(body.id));
      }
      case "carousel": {
        const attached: Record<string, string> = {};
        for (const [index, item] of request.media.entries()) {
          // Uploaded unpublished; Facebook deletes it after about a day if no post uses it.
          const response = await graphPost(http, `${GRAPH}/${pageId}/photos`, { url: item.url, published: "false", access_token: token }, context.signal);
          if (!response.ok) throw await graphError(http, response, "could not upload a photo");
          const id = graphId((await graphRecord(response)).id);
          if (!id) throw fail("facebook", "unknown", "Facebook did not return a photo id.");
          attached[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id });
        }
        return done(graphId((await goLive("feed", { message, ...attached })).id));
      }
      case "video":
      case "short_video": {
        if (!first) throw fail("facebook", "validation_failed", "Facebook needs a video for this post.");
        const title = request.title?.trim();
        return done(graphId((await goLive("videos", { file_url: first.url, description: message, title: title || undefined })).id));
      }
      default:
        throw fail("facebook", "validation_failed", `Facebook does not support ${request.format} posts.`);
    }
  }

  return {
    network: "facebook",
    capabilities: CAPABILITIES.facebook,
    scopes: FACEBOOK_SCOPES,
    refreshMarginMs: FACEBOOK_REFRESH_MARGIN_MS,

    getAuthorizationUrl(request) {
      const url = new URL(DIALOG_URL);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", FACEBOOK_SCOPES.join(","));
      return url;
    },

    exchangeCode: (request) =>
      guard("facebook", async () => {
        const shortLived = await userToken({ redirect_uri: request.redirectUri, code: request.code }, "could not connect the account");
        const tokens = await userToken(
          { grant_type: "fb_exchange_token", fb_exchange_token: shortLived.accessToken },
          "could not finish connecting the account",
        );
        const scopes = await grantedScopes(tokens.accessToken);
        if (scopes.length > 0 && !scopes.includes("pages_manage_posts")) {
          throw fail("facebook", "permission_missing", "Facebook: permission to post to your Pages was not granted. Connect again and allow it.");
        }
        return { ...tokens, scopes };
      }),

    refreshTokens: (tokens) =>
      guard("facebook", () =>
        userToken(
          { grant_type: "fb_exchange_token", fb_exchange_token: tokens.refreshToken ?? tokens.accessToken },
          "could not refresh the connection",
          tokens,
        ),
      ),

    listAccounts: (context) =>
      guard("facebook", async () =>
        (await pages(context))
          .filter((page) => page.canPost && page.accessToken !== undefined)
          .map((page): ConnectedAccount => ({ network: "facebook", kind: "page", remoteId: page.id, displayName: page.name })),
      ),

    validate,
    publish: (context, request) => guard("facebook", () => publish(context, request)),
    // Every post is final when its call answers, so an id is already a post id.
    getPublishStatus: (_context, remotePublishId) =>
      Promise.resolve({ status: "published", remotePostId: remotePublishId, url: postUrl(remotePublishId), publishedAt: http.now() }),
    fetchPostMetrics: () => notBuiltYet("facebook"),
    fetchAccountMetrics: () => notBuiltYet("facebook"),
  };
}
