/**
 * Instagram adapter: Instagram API with Instagram Login (Business Login for
 * Instagram), publishing to a professional account through media containers.
 *
 * Sources (checked 2026-12-10):
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started.md
 * - https://developers.facebook.com/documentation/instagram-platform/reference/access_token.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media_publish.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container.md
 * - https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media.md
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes.md
 *
 * Notes from the docs that shape this file:
 * - The client id and secret are the app's *Instagram* app id and secret, not
 *   the Facebook app id.
 * - Instagram fetches media from a URL itself ("must be on a public server"),
 *   so we pass our signed storage URL and upload nothing.
 * - Publishing is two steps: create a container, then media_publish once the
 *   container's status_code is FINISHED. Videos take a while, so publish()
 *   returns "processing" and getPublishStatus() finishes the job. The publish
 *   id is "{ig-user-id}:{container-id}" because media_publish needs both.
 * - There is no refresh token: the 60-day access token is refreshed with
 *   itself (it must be at least 24 hours old and not yet expired). We store it
 *   as the refresh token too and ask to be refreshed well before expiry.
 * - No revoke call is documented, so there is no revoke(); the creator removes
 *   access in Instagram's settings and we delete our copy of the token.
 * - The docs disagree on the carousel size (10 in the error list, 20 in the
 *   parameter table); we keep to 10. Videos inside carousels are not built yet.
 * - The Content Publishing guide and the refresh_access_token reference page
 *   could not be read on 2026-12-10; the refresh call here follows the
 *   business-login guide.
 */

import { CAPABILITIES } from "../capabilities";
import type {
  AdapterContext,
  AuthTokens,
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
  notBuiltYet,
  oauthForm,
  parseScopes,
  str,
  uncertainOutcome,
  type OAuthAppConfig,
} from "./shared";

export const INSTAGRAM_SCOPES = ["instagram_business_basic", "instagram_business_content_publish"] as const;

/** Refresh the 60-day token once it is about 10 days old, whenever the account next posts. */
export const INSTAGRAM_REFRESH_MARGIN_MS = 50 * 24 * 60 * 60 * 1000;

const AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
const TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const LONG_LIVED_URL = "https://graph.instagram.com/access_token";
const REFRESH_URL = "https://graph.instagram.com/refresh_access_token";
const GRAPH = `https://graph.instagram.com/${META_GRAPH_VERSION}`;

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

export function createInstagramAdapter(config: OAuthAppConfig): PublisherAdapter {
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

  async function longLived(url: string, params: Record<string, string>, what: string, previous?: AuthTokens): Promise<AuthTokens> {
    const response = await graphGet(http, url, params);
    if (!response.ok) {
      const error = await graphError(http, response, what);
      // A token Instagram will not extend is one the creator has to renew by reconnecting.
      throw error.code === "validation_failed" ? fail("instagram", "auth_expired", error.message, { remoteCode: error.remoteCode }) : error;
    }
    const body = await graphRecord(response);
    const accessToken = str(body.access_token);
    if (!accessToken) throw fail("instagram", "unknown", "Instagram returned no long-lived access token.");
    const expiresAt = expiryFrom(http.now(), body.expires_in);
    return {
      accessToken,
      refreshToken: accessToken,
      scopes: previous?.scopes ?? [],
      ...(expiresAt ? { expiresAt, refreshExpiresAt: expiresAt } : {}),
    };
  }

  return {
    network: "instagram",
    capabilities: CAPABILITIES.instagram,
    scopes: INSTAGRAM_SCOPES,
    refreshMarginMs: INSTAGRAM_REFRESH_MARGIN_MS,

    getAuthorizationUrl(request) {
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", INSTAGRAM_SCOPES.join(","));
      url.searchParams.set("state", request.state);
      return url;
    },

    exchangeCode: (request) =>
      guard("instagram", async () => {
        const raw = await oauthForm(
          http,
          TOKEN_URL,
          {
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: "authorization_code",
            redirect_uri: request.redirectUri,
            code: request.code.replace(/#_$/, ""), // Instagram appends "#_" to the redirect
          },
          "exchange",
        );
        // Documented as { data: [ { access_token, user_id, permissions } ] }; accept the flat form too.
        const first = Array.isArray(raw.data) ? (raw.data as unknown[])[0] : undefined;
        const body = typeof first === "object" && first !== null ? (first as Record<string, unknown>) : raw;
        const shortLived = str(body.access_token);
        if (!shortLived) throw fail("instagram", "unknown", "Instagram returned no access token.");
        const granted = parseScopes(body.permissions);
        if (granted.length > 0 && !granted.includes("instagram_business_content_publish")) {
          throw fail("instagram", "permission_missing", "Instagram: permission to publish was not granted. Connect again and allow it.");
        }
        const tokens = await longLived(
          LONG_LIVED_URL,
          { grant_type: "ig_exchange_token", client_secret: config.clientSecret, access_token: shortLived },
          "could not finish connecting the account",
        );
        return { ...tokens, scopes: granted };
      }),

    refreshTokens: (tokens) =>
      guard("instagram", () =>
        longLived(
          REFRESH_URL,
          { grant_type: "ig_refresh_token", access_token: tokens.refreshToken ?? tokens.accessToken },
          "could not refresh the connection",
          tokens,
        ),
      ),

    listAccounts: (context) =>
      guard("instagram", async () => {
        const response = await graphGet(
          http,
          `${GRAPH}/me`,
          { fields: "user_id,username,name,account_type,profile_picture_url", access_token: context.tokens.accessToken },
          context.signal,
        );
        if (!response.ok) throw await graphError(http, response, "could not read the account");
        const me = await graphRecord(response);
        // user_id is the professional account's id, the one /{id}/media takes; id is app-scoped.
        const remoteId = graphId(me.user_id) ?? graphId(me.id);
        if (!remoteId) throw fail("instagram", "unknown", "Instagram returned no account id.");
        const handle = str(me.username);
        const avatarUrl = str(me.profile_picture_url);
        const account: ConnectedAccount = {
          network: "instagram",
          kind: "business",
          remoteId,
          displayName: str(me.name) ?? handle ?? "Instagram account",
          ...(handle !== undefined ? { handle } : {}),
          ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        };
        return [account];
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
