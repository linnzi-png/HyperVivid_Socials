/**
 * Instagram adapter: Instagram API with Unified Login (built on Facebook Login
 * for Business), publishing to a professional account through media containers.
 *
 * Meta's console (2026-12-12): "API setup with Instagram login is not available
 * for newer apps", so this is the only setup a new app can use.
 *
 * Sources (checked 2026-12-12):
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/migration
 * Publishing references (checked 2026-12-10):
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media_publish.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes.md
 *
 * Notes from the docs that shape this file:
 * - The client id and secret are the Meta app's own id and secret. Login goes
 *   to the Facebook dialog with a config_id: a Facebook Login for Business
 *   configuration made in the App Dashboard, which holds the permissions and
 *   assets we ask for. The config_id is not a secret.
 * - The code is exchanged for a Business Integration System User access token.
 *   It belongs to the person's business portfolio, and /me is that system user,
 *   not the Instagram account: accounts come from /me/assigned_instagram_accounts
 *   and every call names the Instagram account id on graph.facebook.com.
 * - Whether the token expires is set on the configuration. Refreshing one that
 *   does (the token management API, which needs the client business id) is not
 *   built: an expired token means reconnecting.
 * - The documented login URL shows no state parameter. We send one, as the
 *   Facebook dialog it opens accepts it; unverified until a live connect.
 * - Instagram fetches media from a URL itself ("must be on a public server"),
 *   so we pass our signed storage URL and upload nothing.
 * - Publishing is two steps: create a container, then media_publish once the
 *   container's status_code is FINISHED. Videos take a while, so publish()
 *   returns "processing" and getPublishStatus() finishes the job. The publish
 *   id is "{ig-user-id}:{container-id}" because media_publish needs both.
 * - No revoke call is used, so there is no revoke(); the person removes the
 *   app from their business portfolio and we delete our copy of the token.
 * - The docs disagree on the carousel size (10 in the error list, 20 in the
 *   parameter table); we keep to 10. Videos inside carousels are not built yet.
 */

import { CAPABILITIES } from "../capabilities";
import type {
  AdapterContext,
  ConnectedAccount,
  MediaAsset,
  PublishRequest,
  PublishResult,
  PublisherAdapter,
  ValidationIssue,
} from "../types";
import { META_GRAPH_VERSION, graphError, graphGet, graphPost, graphRecord, graphId, isGraphId } from "./meta";
import {
  createHttp,
  expiryFrom,
  fail,
  guard,
  isRecord,
  notBuiltYet,
  readJson,
  str,
  uncertainOutcome,
  type OAuthAppConfig,
} from "./shared";

export const INSTAGRAM_SCOPES = ["instagram_basic", "instagram_content_publish"] as const;

/** The Meta app's id and secret, plus the Facebook Login for Business configuration to log in with. */
export interface InstagramAppConfig extends OAuthAppConfig {
  readonly configId: string;
}

const DIALOG_URL = "https://www.facebook.com/dialog/oauth";
const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const TOKEN_URL = `${GRAPH}/oauth/access_token`;
/** 100 accounts a page, so 2,000 accounts in one connect. */
const ACCOUNT_PAGES_MAX = 20;

const MB = 1024 * 1024;
const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime"]);
const VIDEO_CHECK_MS = 15_000;
const IMAGE_CHECK_MS = 5_000;

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

function validate(request: PublishRequest): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const media = (message: string, code: ValidationIssue["code"] = "invalid_option") =>
    issues.push({ code, field: "media", message });

  for (const item of request.media) {
    if (item.kind === "image") {
      if (item.mimeType !== "image/jpeg") media("Instagram accepts JPEG images only.", "media_kind_mismatch");
      if (item.sizeBytes > 8 * MB) media("Instagram images can be 8 MB at most.");
      if (request.format !== "story" && item.width && item.height) {
        const ratio = item.width / item.height;
        if (ratio < 0.8 - 0.005 || ratio > 1.91 + 0.005) {
          media("Instagram feed images must be between 4:5 (portrait) and 1.91:1 (landscape).");
        }
      }
    } else {
      const story = request.format === "story";
      if (!VIDEO_TYPES.has(item.mimeType)) media("Instagram accepts MP4 and MOV videos only.", "media_kind_mismatch");
      if (item.sizeBytes > (story ? 100 : 300) * MB) media(`Instagram ${story ? "story videos" : "Reels"} can be ${story ? 100 : 300} MB at most.`);
      if (item.durationSeconds !== undefined) {
        const max = story ? 60 : 15 * 60;
        if (item.durationSeconds < 3 || item.durationSeconds > max) {
          media(`Instagram ${story ? "story videos" : "Reels"} must be between 3 seconds and ${story ? "60 seconds" : "15 minutes"} long.`);
        }
      }
    }
  }

  if (request.format === "carousel") {
    if (request.media.length < 2) media("An Instagram carousel needs at least 2 images.", "media_missing");
    if (request.media.some((m) => m.kind === "video")) {
      media("Amplivid can post image carousels to Instagram for now; videos inside a carousel are not built yet.", "media_kind_mismatch");
    }
  }

  if (request.format !== "story") {
    if (countMatches(request.caption, /#[\p{L}\p{N}_]+/gu) > 30) {
      issues.push({ code: "invalid_option", field: "caption", message: "Instagram allows 30 hashtags in a caption." });
    }
    if (countMatches(request.caption, /(^|[^\p{L}\p{N}_.])@[\p{L}\p{N}_.]+/gu) > 20) {
      issues.push({ code: "invalid_option", field: "caption", message: "Instagram allows 20 @mentions in a caption." });
    }
  }
  return issues;
}

function splitPublishId(remotePublishId: string): { user: string; container: string } {
  const [user, container, ...rest] = remotePublishId.split(":");
  if (!user || !container || rest.length > 0 || !isGraphId(user) || !isGraphId(container)) {
    throw fail("instagram", "unknown", "Instagram: this post's publish id is not one Amplivid made.");
  }
  return { user, container };
}

export function createInstagramAdapter(config: InstagramAppConfig): PublisherAdapter {
  const http = createHttp("instagram", config);

  async function createContainer(context: AdapterContext, user: string, params: Record<string, string | undefined>): Promise<string> {
    const response = await graphPost(http, `${GRAPH}/${user}/media`, { ...params, access_token: context.tokens.accessToken }, context.signal);
    if (!response.ok) throw await graphError(http, response, "could not prepare the post");
    const id = graphId((await graphRecord(response)).id);
    if (!id) throw fail("instagram", "unknown", "Instagram did not return a container id.");
    return id;
  }

  function mediaParams(item: MediaAsset): Record<string, string | undefined> {
    return item.kind === "image" ? { image_url: item.url, alt_text: item.altText?.slice(0, 1000) } : { video_url: item.url };
  }

  /** Checks the container and, once Instagram has finished with it, makes the post live. */
  async function advance(context: AdapterContext, user: string, container: string, checkAfterMs: number): Promise<PublishResult> {
    const remotePublishId = `${user}:${container}`;
    const statusResponse = await graphGet(
      http,
      `${GRAPH}/${container}`,
      { fields: "status_code,status", access_token: context.tokens.accessToken },
      context.signal,
    );
    if (!statusResponse.ok) throw await graphError(http, statusResponse, "could not check the post");
    const state = await graphRecord(statusResponse);
    const status = str(state.status_code);

    if (status === "ERROR") {
      const detail = str(state.status);
      throw fail("instagram", "media_rejected", `Instagram could not process the media${detail ? ` (${detail})` : ""}.`);
    }
    if (status === "EXPIRED") {
      throw fail("instagram", "validation_failed", "Instagram did not finish this post within 24 hours, so it was dropped. Post it again.");
    }
    if (status === "PUBLISHED") {
      // Already live from an earlier call whose answer we never saw. The
      // container does not say which media it became, so its own id stands in.
      return { status: "published", remotePostId: container, publishedAt: http.now() };
    }
    if (status !== "FINISHED") return { status: "processing", remotePublishId, checkAfterMs };

    let response: Response;
    try {
      response = await graphPost(
        http,
        `${GRAPH}/${user}/media_publish`,
        { creation_id: container, access_token: context.tokens.accessToken },
        context.signal,
      );
    } catch (error) {
      throw uncertainOutcome(error);
    }
    if (!response.ok) throw uncertainOutcome(await graphError(http, response, "could not publish the post"));
    const mediaId = graphId((await graphRecord(response)).id);
    if (!mediaId) throw fail("instagram", "unknown", "Instagram published the post but returned no id.");
    const url = await permalink(context, mediaId);
    return { status: "published", remotePostId: mediaId, publishedAt: http.now(), ...(url ? { url } : {}) };
  }

  /** The post's link. Best effort: the post is live either way. */
  async function permalink(context: AdapterContext, mediaId: string): Promise<string | undefined> {
    try {
      const response = await graphGet(http, `${GRAPH}/${mediaId}`, { fields: "permalink", access_token: context.tokens.accessToken }, context.signal);
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const link = str((await graphRecord(response)).permalink);
      return link?.startsWith("https://") ? link : undefined;
    } catch {
      return undefined;
    }
  }

  async function publish(context: AdapterContext, request: PublishRequest): Promise<PublishResult> {
    const issues = validate(request);
    if (issues.length > 0) throw fail("instagram", "validation_failed", `Instagram: ${issues.map((i) => i.message).join(" ")}`);
    const user = request.account.remoteId;
    if (!isGraphId(user)) throw fail("instagram", "unknown", "Instagram: the connected account has no valid id. Reconnect it.");
    const first = request.media[0];
    if (!first) throw fail("instagram", "validation_failed", "Instagram needs an image or video for this post.");
    const caption = request.caption.length > 0 ? request.caption : undefined;

    let container: string;
    if (request.format === "carousel") {
      const children: string[] = [];
      for (const item of request.media) {
        children.push(await createContainer(context, user, { ...mediaParams(item), is_carousel_item: "true" }));
      }
      container = await createContainer(context, user, { media_type: "CAROUSEL", children: children.join(","), caption });
    } else if (request.format === "story") {
      container = await createContainer(context, user, { media_type: "STORIES", ...mediaParams(first) });
    } else if (request.format === "short_video") {
      container = await createContainer(context, user, { media_type: "REELS", video_url: first.url, caption, share_to_feed: "true" });
    } else if (request.format === "image") {
      container = await createContainer(context, user, { ...mediaParams(first), caption });
    } else {
      throw fail("instagram", "validation_failed", `Instagram does not support ${request.format} posts.`);
    }

    // Instagram downloads and transcodes video after the container is made.
    if (request.media.some((m) => m.kind === "video")) {
      return { status: "processing", remotePublishId: `${user}:${container}`, checkAfterMs: VIDEO_CHECK_MS };
    }
    return advance(context, user, container, IMAGE_CHECK_MS);
  }

  return {
    network: "instagram",
    capabilities: CAPABILITIES.instagram,
    scopes: INSTAGRAM_SCOPES,

    getAuthorizationUrl(request) {
      const url = new URL(DIALOG_URL);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("config_id", config.configId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_type", "code");
      // The login URL the App Dashboard generates carries this, so that the
      // response_type above is honoured for a system-user configuration.
      url.searchParams.set("override_default_response_type", "true");
      // Always offer both the Instagram and the Facebook way of logging in.
      url.searchParams.set("prompt", "login");
      url.searchParams.set("state", request.state);
      return url;
    },

    exchangeCode: (request) =>
      guard("instagram", async () => {
        // As documented for this login: app id, app secret and code, with no redirect_uri.
        const response = await graphGet(http, TOKEN_URL, {
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code: request.code,
        });
        if (!response.ok) throw await graphError(http, response, "could not connect the account");
        const body = await graphRecord(response);
        const accessToken = str(body.access_token);
        if (!accessToken) throw fail("instagram", "unknown", "Instagram returned no access token.");
        const expiresAt = expiryFrom(http.now(), body.expires_in);
        // The permissions are fixed by the configuration; the token answer does not list them.
        return { accessToken, scopes: [...INSTAGRAM_SCOPES], ...(expiresAt ? { expiresAt } : {}) };
      }),

    refreshTokens: () =>
      Promise.reject(fail("instagram", "auth_expired", "Instagram: this connection has expired. Connect the account again.")),

    listAccounts: (context) =>
      guard("instagram", async () => {
        const accounts: ConnectedAccount[] = [];
        // Meta pages this list. We ask for the next page with the "after"
        // cursor (never by following a URL from the response) until a page
        // has no "next". The page cap only stops a cursor that never ends.
        let after: string | undefined;
        for (let page = 0; page < ACCOUNT_PAGES_MAX; page += 1) {
          const response = await graphGet(
            http,
            `${GRAPH}/me/assigned_instagram_accounts`,
            {
              fields: "id,username,name,profile_picture_url",
              limit: "100",
              ...(after !== undefined ? { after } : {}),
              access_token: context.tokens.accessToken,
            },
            context.signal,
          );
          if (!response.ok) throw await graphError(http, response, "could not read the shared Instagram accounts");
          const json = await readJson(response);
          const rows = isRecord(json) && Array.isArray(json.data) ? (json.data as unknown[]) : [];
          for (const row of rows) {
            if (!isRecord(row)) continue;
            const remoteId = graphId(row.id);
            if (!remoteId) continue;
            const handle = str(row.username);
            const avatarUrl = str(row.profile_picture_url);
            accounts.push({
              network: "instagram",
              kind: "business",
              remoteId,
              displayName: str(row.name) ?? handle ?? "Instagram account",
              ...(handle !== undefined ? { handle } : {}),
              ...(avatarUrl !== undefined ? { avatarUrl } : {}),
            });
          }
          const paging = isRecord(json) && isRecord(json.paging) ? json.paging : undefined;
          const next = paging && isRecord(paging.cursors) ? str(paging.cursors.after) : undefined;
          if (!paging || str(paging.next) === undefined || next === undefined || next === after) break;
          after = next;
        }
        return accounts;
      }),

    validate,
    publish: (context, request) => guard("instagram", () => publish(context, request)),
    getPublishStatus: (context, remotePublishId) =>
      guard("instagram", async () => {
        const { user, container } = splitPublishId(remotePublishId);
        return advance(context, user, container, VIDEO_CHECK_MS);
      }),
    fetchPostMetrics: () => notBuiltYet("instagram"),
    fetchAccountMetrics: () => notBuiltYet("instagram"),
  };
}
