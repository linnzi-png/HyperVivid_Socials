/**
 * YouTube adapter: Google OAuth 2.0 (web server flow) + YouTube Data API v3
 * resumable uploads (videos.insert, part=snippet,status).
 *
 * Sources (checked 2026-12-02):
 * - https://developers.google.com/identity/protocols/oauth2/web-server
 * - https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
 * - https://developers.google.com/youtube/v3/docs/videos/insert
 * - https://developers.google.com/youtube/v3/docs/channels/list
 * - https://developers.google.com/youtube/v3/docs/commentThreads/list (checked 2026-12-17)
 * - https://developers.google.com/youtube/v3/docs/search/list and
 *   .../determine_quota_cost (checked 2026-12-17): a project gets 100
 *   search.list calls a day by default, apart from the shared quota.
 *
 * Notes from the docs that shape this file:
 * - access_type=offline + prompt=consent so Google returns a refresh token
 *   every time the user connects. Refresh responses carry no new refresh token,
 *   so the old one is kept.
 * - The web-server page does not document PKCE; Google's token endpoint accepts
 *   it (documented on the installed-apps page). We send code_challenge (S256)
 *   and code_verifier only when the caller provides them.
 * - The videos.insert page says (2026-12-02) uploads from unverified API
 *   projects are not restricted to private.
 * - The upload body is streamed from storage, so a failed PUT is not resumed
 *   in place: it fails with network_unavailable and the scheduler retries the
 *   whole publish. YouTube has no idempotency key.
 */

import { CAPABILITIES } from "../capabilities";
import type { PublisherErrorCode } from "../errors";
import type {
  AdapterContext,
  AuthTokens,
  ConnectedAccount,
  FoundPost,
  PostSearch,
  PublishRequest,
  PublishResult,
  PublisherAdapter,
  PostMetrics,
  PostedComment,
  RemoteComment,
  RemotePost,
  ValidationIssue,
  Visibility,
} from "../types";
import {
  bearer,
  createHttp,
  downloadMedia,
  errorFromResponse,
  fail,
  guard,
  isRecord,
  num,
  oauthForm,
  readJson,
  send,
  uncertainOutcome,
  str,
  tokensFromResponse,
  type OAuthAppConfig,
} from "./shared";

/**
 * commentThreads.list accepts only this scope with OAuth. It is broader than
 * reading (it also allows managing the channel), and we use it only to read
 * comments.
 */
export const YOUTUBE_COMMENTS_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  YOUTUBE_COMMENTS_SCOPE,
] as const;

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
/** snippet.description is limited to 5000 bytes (not characters). */
const MAX_DESCRIPTION_BYTES = 5000;
/** Most ids one videos.list call takes, and most items one playlist page returns. */
const VIDEO_PAGE = 50;
/** Most comment threads one commentThreads.list call returns. */
const COMMENT_PAGE = 100;
/** commentThreads.insert takes 1 to 10,000 characters. */
const MAX_COMMENT_CHARS = 10_000;

const PRIVACY_FOR: Readonly<Record<Visibility, "public" | "unlisted" | "private" | undefined>> = {
  public: "public",
  unlisted: "unlisted",
  private: "private",
  followers: undefined,
};

function codeForReason(reason: string | undefined): PublisherErrorCode | undefined {
  switch (reason) {
    case "authError":
    case "invalidCredentials":
      return "auth_expired";
    case "quotaExceeded":
    case "rateLimitExceeded":
    case "userRateLimitExceeded":
    case "uploadLimitExceeded":
      return "rate_limited";
    case "insufficientPermissions":
    case "forbidden":
    case "youtubeSignupRequired":
    case "channelForbidden":
      return "permission_missing";
    case "invalidTitle":
    case "invalidDescription":
    case "invalidTags":
    case "invalidCategoryId":
    case "invalidVideoMetadata":
    case "invalidPublishAt":
    case "forbiddenPrivacySetting":
    case "forbiddenLicenseSetting":
    case "defaultLanguageNotSet":
    case "invalidRecordingDetails":
    case "invalidVideoGameRating":
      return "validation_failed";
    case "mediaBodyRequired":
    case "invalidFilename":
      return "media_rejected";
    case "backendError":
      return "network_unavailable";
    default:
      return undefined;
  }
}

export function createYouTubeAdapter(config: OAuthAppConfig): PublisherAdapter {
  const http = createHttp("youtube", config);
  const capabilities = CAPABILITIES.youtube;

  /** Turns a Google API error body ({ error: { code, message, errors: [{ reason }] } }) into a PublisherError. */
  async function apiError(response: Response, what: string) {
    const json = await readJson(response);
    const error = isRecord(json) && isRecord(json.error) ? json.error : {};
    const first: unknown = Array.isArray(error.errors) ? error.errors[0] : undefined;
    const reason = isRecord(first) ? str(first.reason) : undefined;
    const message = str(error.message);
    let code = codeForReason(reason);
    if (response.status === 401) code = "auth_expired";
    return errorFromResponse(http, response, {
      code,
      message: `${what}${message ? `: ${message}` : ` (HTTP ${response.status})`}${reason ? ` [${reason}]` : ""}.`,
      remoteCode: reason,
    });
  }

  async function getJson(context: AdapterContext, url: string, what: string): Promise<Record<string, unknown>> {
    const response = await send(http, url, {
      method: "GET",
      headers: { Authorization: bearer(context.tokens), Accept: "application/json" },
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (!response.ok) throw await apiError(response, what);
    const json = await readJson(response);
    return isRecord(json) ? json : {};
  }

  function metricsOf(item: Record<string, unknown>): PostMetrics | undefined {
    const remotePostId = str(item.id);
    if (remotePostId === undefined) return undefined;
    const statistics = isRecord(item.statistics) ? item.statistics : {};
    // A video with likes or comments hidden or turned off has no such count.
    const views = num(statistics.viewCount);
    const likes = num(statistics.likeCount);
    const comments = num(statistics.commentCount);
    return {
      remotePostId,
      fetchedAt: http.now(),
      ...(views !== undefined ? { views } : {}),
      ...(likes !== undefined ? { likes } : {}),
      ...(comments !== undefined ? { comments } : {}),
    };
  }

  async function videos(context: AdapterContext, ids: readonly string[], part: string): Promise<Record<string, unknown>[]> {
    const found: Record<string, unknown>[] = [];
    for (let i = 0; i < ids.length; i += VIDEO_PAGE) {
      const query = new URLSearchParams({ part, id: ids.slice(i, i + VIDEO_PAGE).join(","), maxResults: String(VIDEO_PAGE) });
      const body = await getJson(context, `${API}/videos?${query}`, "could not read video numbers");
      if (Array.isArray(body.items)) found.push(...body.items.filter(isRecord));
    }
    return found;
  }

  function postOf(item: Record<string, unknown>): RemotePost | undefined {
    const metrics = metricsOf(item);
    if (!metrics) return undefined;
    const snippet = isRecord(item.snippet) ? item.snippet : {};
    const thumbnails = isRecord(snippet.thumbnails) ? snippet.thumbnails : {};
    const thumb = isRecord(thumbnails.medium) ? thumbnails.medium : isRecord(thumbnails.default) ? thumbnails.default : {};
    const title = str(snippet.title);
    const thumbnailUrl = str(thumb.url);
    const published = str(snippet.publishedAt);
    const publishedAt = published !== undefined ? new Date(published) : undefined;
    return {
      remotePostId: metrics.remotePostId,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(metrics.remotePostId)}`,
      metrics,
      ...(title !== undefined ? { title } : {}),
      ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
      ...(publishedAt !== undefined && !Number.isNaN(publishedAt.getTime()) ? { publishedAt } : {}),
    };
  }

  /**
   * search.list (most viewed first) gives ids only, so the numbers come from
   * videos.list and each channel's subscriber count from channels.list. One
   * search call per request: Google allows a project few of them a day.
   */
  async function searchPosts(context: AdapterContext, search: PostSearch): Promise<FoundPost[]> {
    const limit = Math.max(1, Math.min(VIDEO_PAGE, Math.floor(search.limit)));
    const query = new URLSearchParams({
      part: "snippet",
      type: "video",
      q: search.terms,
      order: "viewCount",
      publishedAfter: search.publishedAfter.toISOString(),
      safeSearch: "moderate",
      maxResults: String(limit),
    });
    const found = await getJson(context, `${API}/search?${query}`, "could not search YouTube");
    const ids: string[] = [];
    for (const item of Array.isArray(found.items) ? found.items.filter(isRecord) : []) {
      const videoId = isRecord(item.id) ? str(item.id.videoId) : undefined;
      if (videoId !== undefined && !ids.includes(videoId)) ids.push(videoId);
    }
    if (ids.length === 0) return [];

    const posts: { post: RemotePost; authorId: string; authorName: string | undefined }[] = [];
    for (const item of await videos(context, ids.slice(0, limit), "snippet,statistics")) {
      const post = postOf(item);
      const snippet = isRecord(item.snippet) ? item.snippet : {};
      const authorId = str(snippet.channelId);
      if (post && authorId !== undefined) posts.push({ post, authorId, authorName: str(snippet.channelTitle) });
    }

    const followers = new Map<string, number>();
    const channelIds = [...new Set(posts.map((p) => p.authorId))];
    for (let i = 0; i < channelIds.length; i += VIDEO_PAGE) {
      const channelQuery = new URLSearchParams({ part: "statistics", id: channelIds.slice(i, i + VIDEO_PAGE).join(","), maxResults: String(VIDEO_PAGE) });
      const body = await getJson(context, `${API}/channels?${channelQuery}`, "could not read the channels");
      for (const channel of Array.isArray(body.items) ? body.items.filter(isRecord) : []) {
        const id = str(channel.id);
        const statistics = isRecord(channel.statistics) ? channel.statistics : {};
        const count = statistics.hiddenSubscriberCount === true ? undefined : num(statistics.subscriberCount);
        if (id !== undefined && count !== undefined) followers.set(id, count);
      }
    }

    return posts
      .map(({ post, authorId, authorName }) => {
        const authorFollowers = followers.get(authorId);
        return {
          ...post,
          authorId,
          ...(authorName !== undefined ? { authorName } : {}),
          ...(authorFollowers !== undefined ? { authorFollowers } : {}),
        };
      })
      .sort((a, b) => (b.metrics.views ?? 0) - (a.metrics.views ?? 0));
  }

  async function listRecentPosts(context: AdapterContext, account: ConnectedAccount, limit: number): Promise<RemotePost[]> {
    const channelQuery = new URLSearchParams({ part: "contentDetails", id: account.remoteId });
    const channels = await getJson(context, `${API}/channels?${channelQuery}`, "could not read the channel");
    const channel: unknown = Array.isArray(channels.items) ? channels.items[0] : undefined;
    const details = isRecord(channel) && isRecord(channel.contentDetails) ? channel.contentDetails : {};
    const playlists = isRecord(details.relatedPlaylists) ? details.relatedPlaylists : {};
    const uploads = str(playlists.uploads);
    if (uploads === undefined) return [];

    // The uploads playlist is newest first.
    const ids: string[] = [];
    let pageToken: string | undefined;
    while (ids.length < limit) {
      const query = new URLSearchParams({
        part: "contentDetails",
        playlistId: uploads,
        maxResults: String(Math.min(VIDEO_PAGE, limit - ids.length)),
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      const response = await send(http, `${API}/playlistItems?${query}`, {
        method: "GET",
        headers: { Authorization: bearer(context.tokens), Accept: "application/json" },
        ...(context.signal ? { signal: context.signal } : {}),
      });
      // A channel that has never uploaded has no uploads playlist yet.
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        break;
      }
      if (!response.ok) throw await apiError(response, "could not list the channel's videos");
      const json = await readJson(response);
      const page = isRecord(json) ? json : {};
      const items = Array.isArray(page.items) ? page.items.filter(isRecord) : [];
      for (const item of items) {
        const videoId = isRecord(item.contentDetails) ? str(item.contentDetails.videoId) : undefined;
        if (videoId !== undefined) ids.push(videoId);
      }
      pageToken = str(page.nextPageToken);
      if (pageToken === undefined || items.length === 0) break;
    }

    const posts = (await videos(context, ids.slice(0, limit), "snippet,statistics")).map(postOf).filter((p): p is RemotePost => p !== undefined);
    // videos.list does not promise the order asked for; put newest first again.
    return posts.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  }

  async function publish(context: AdapterContext, request: PublishRequest): Promise<PublishResult> {
    const issues = validate(request);
    if (issues.length > 0) throw fail("youtube", "validation_failed", `YouTube: ${issues.map((i) => i.message).join(" ")}`);
    const media = request.media[0];
    const privacyStatus = PRIVACY_FOR[request.visibility];
    const title = request.title?.trim();
    if (!media || media.kind !== "video") throw fail("youtube", "validation_failed", "YouTube needs one video.");
    if (!privacyStatus) throw fail("youtube", "validation_failed", `YouTube has no "${request.visibility}" visibility.`);
    if (!title) throw fail("youtube", "validation_failed", "YouTube needs a title.");

    const options = request.options ?? {};
    const snippet: Record<string, unknown> = { title, description: request.caption };
    if (typeof options.categoryId === "string") snippet.categoryId = options.categoryId;
    if (Array.isArray(options.tags)) snippet.tags = options.tags;
    const status: Record<string, unknown> = { privacyStatus };
    if (typeof options.madeForKids === "boolean") status.selfDeclaredMadeForKids = options.madeForKids;

    // Download first, so a storage failure never opens an upload session.
    const download = await downloadMedia(http, media, context.signal);

    // Step 1: open the resumable session.
    const url = new URL(UPLOAD_URL);
    url.searchParams.set("uploadType", "resumable");
    url.searchParams.set("part", "snippet,status");
    let session: Response;
    try {
      session = await send(http, url, {
        method: "POST",
        headers: {
          Authorization: bearer(context.tokens),
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(download.size),
          "X-Upload-Content-Type": download.contentType,
        },
        body: JSON.stringify({ snippet, status }),
        ...(context.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      await download.body.cancel().catch(() => undefined);
      throw error;
    }
    const location = session.headers.get("location");
    if (!session.ok || !location) {
      await download.body.cancel().catch(() => undefined);
      if (!session.ok) throw await apiError(session, "could not start the upload");
      throw fail("youtube", "unknown", "YouTube did not return an upload session URL.");
    }
    await session.body?.cancel().catch(() => undefined);

    // Step 2: stream the file to the session URI in one PUT.
    const init: RequestInit & { duplex: "half" } = {
      method: "PUT",
      headers: {
        Authorization: bearer(context.tokens),
        "Content-Type": download.contentType,
        "Content-Length": String(download.size),
      },
      body: download.body,
      duplex: "half", // required by fetch for a streamed request body
      ...(context.signal ? { signal: context.signal } : {}),
    };
    let upload: Response;
    try {
      upload = await send(http, location, init);
    } catch (error) {
      throw uncertainOutcome(error);
    }
    if (upload.status === 404) {
      // The session is gone, so no video was created from it: safe to start again.
      throw fail("youtube", "network_unavailable", "YouTube: the upload session expired; the upload will start again.");
    }
    if (!upload.ok) throw uncertainOutcome(await apiError(upload, "the upload failed"));
    const json = await readJson(upload);
    const videoId = isRecord(json) ? str(json.id) : undefined;
    if (!videoId) throw fail("youtube", "unknown", "YouTube accepted the upload but returned no video id.");
    return {
      status: "published",
      remotePostId: videoId,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      publishedAt: http.now(),
    };
  }

  /** Reports a rejected or failed upload; otherwise the video exists and counts as published. */
  async function getPublishStatus(context: AdapterContext, videoId: string): Promise<PublishResult> {
    const url = new URL(`${API}/videos`);
    url.searchParams.set("part", "status");
    url.searchParams.set("id", videoId);
    const body = await getJson(context, url.toString(), "could not read the video's status");
    const items = Array.isArray(body.items) ? body.items : [];
    const video: unknown = items[0];
    if (!isRecord(video)) throw fail("youtube", "unknown", `YouTube video ${videoId} was not found.`);
    const status = isRecord(video.status) ? video.status : {};
    const uploadStatus = str(status.uploadStatus);
    if (uploadStatus === "rejected" || uploadStatus === "failed") {
      const reason = str(status.rejectionReason) ?? str(status.failureReason);
      throw fail("youtube", "media_rejected", `YouTube ${uploadStatus} the video${reason ? ` (${reason})` : ""}.`, {
        remoteCode: reason,
      });
    }
    return {
      status: "published",
      remotePostId: videoId,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      publishedAt: http.now(),
    };
  }

  /**
   * commentThreads.insert: a new top-level comment on a video, written as the
   * channel. (Docs read 2026-12-20: text is 1 to 10,000 characters after trimming.)
   */
  async function commentOnPost(context: AdapterContext, remotePostId: string, text: string): Promise<PostedComment> {
    const body = text.trim();
    if (body.length < 1 || body.length > MAX_COMMENT_CHARS) {
      throw fail("youtube", "validation_failed", `A YouTube comment must be 1 to ${MAX_COMMENT_CHARS} characters.`);
    }
    let response: Response;
    try {
      response = await send(http, `${API}/commentThreads?part=snippet`, {
        method: "POST",
        headers: { Authorization: bearer(context.tokens), "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ snippet: { videoId: remotePostId, topLevelComment: { snippet: { textOriginal: body } } } }),
        ...(context.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      // The comment may be live even though the answer never arrived.
      throw uncertainOutcome(error);
    }
    if (!response.ok) {
      const error = await apiError(response, "could not post the comment");
      throw response.status >= 500 ? uncertainOutcome(error) : error;
    }
    const json = await readJson(response);
    const thread = isRecord(json) ? json : {};
    const snippet = isRecord(thread.snippet) ? thread.snippet : {};
    const top = isRecord(snippet.topLevelComment) ? snippet.topLevelComment : {};
    const id = str(top.id) ?? str(thread.id);
    if (id === undefined) throw fail("youtube", "outcome_unknown", "YouTube accepted the comment but did not return it. Check the video before trying again.");
    return { remoteCommentId: id, url: `https://www.youtube.com/watch?v=${encodeURIComponent(remotePostId)}&lc=${encodeURIComponent(id)}` };
  }

  async function listRecentComments(context: AdapterContext, account: ConnectedAccount, limit: number): Promise<RemoteComment[]> {
    const found: RemoteComment[] = [];
    let pageToken: string | undefined;
    let asked = 0;
    // The creator's own comments are skipped, so a page can add fewer than it holds; `asked` keeps that from looping.
    while (found.length < limit && asked < limit) {
      const size = Math.min(COMMENT_PAGE, limit - asked);
      const query = new URLSearchParams({
        part: "snippet",
        allThreadsRelatedToChannelId: account.remoteId,
        order: "time",
        textFormat: "plainText",
        maxResults: String(size),
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      const response = await send(http, `${API}/commentThreads?${query}`, {
        method: "GET",
        headers: { Authorization: bearer(context.tokens), Accept: "application/json" },
        ...(context.signal ? { signal: context.signal } : {}),
      });
      if (!response.ok) {
        const error = await apiError(response, "could not read comments");
        // A channel with comments turned off has nothing to read; that is not a failure.
        if (error.remoteCode === "commentsDisabled") break;
        throw error;
      }
      const json = await readJson(response);
      const body = isRecord(json) ? json : {};
      asked += size;
      for (const item of Array.isArray(body.items) ? body.items : []) {
        if (!isRecord(item) || !isRecord(item.snippet)) continue;
        const top = item.snippet.topLevelComment;
        if (!isRecord(top) || !isRecord(top.snippet)) continue;
        const id = str(top.id);
        const text = str(top.snippet.textDisplay)?.trim();
        if (id === undefined || !text) continue;
        const author = isRecord(top.snippet.authorChannelId) ? str(top.snippet.authorChannelId.value) : undefined;
        if (author === account.remoteId) continue;
        const remotePostId = str(item.snippet.videoId);
        const likes = num(top.snippet.likeCount);
        const published = str(top.snippet.publishedAt);
        const publishedAt = published !== undefined ? new Date(published) : undefined;
        found.push({
          remoteCommentId: id,
          text,
          ...(remotePostId !== undefined ? { remotePostId } : {}),
          ...(likes !== undefined ? { likes } : {}),
          ...(publishedAt !== undefined && !Number.isNaN(publishedAt.getTime()) ? { publishedAt } : {}),
        });
        if (found.length >= limit) break;
      }
      pageToken = str(body.nextPageToken);
      if (pageToken === undefined) break;
    }
    return found;
  }

  function validate(request: PublishRequest): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    if (new TextEncoder().encode(request.caption).length > MAX_DESCRIPTION_BYTES) {
      issues.push({
        code: "caption_too_long",
        field: "caption",
        message: `YouTube allows ${MAX_DESCRIPTION_BYTES} bytes in a description (accented letters and emoji take more than one).`,
      });
    }
    if (/[<>]/.test(request.title ?? "")) {
      issues.push({ code: "invalid_option", field: "title", message: "YouTube titles cannot contain < or >." });
    }
    if (/[<>]/.test(request.caption)) {
      issues.push({ code: "invalid_option", field: "caption", message: "YouTube descriptions cannot contain < or >." });
    }
    const options = request.options ?? {};
    if (options.madeForKids !== undefined && typeof options.madeForKids !== "boolean") {
      issues.push({ code: "invalid_option", field: "options", message: "YouTube option madeForKids must be true or false." });
    }
    if (options.categoryId !== undefined && typeof options.categoryId !== "string") {
      issues.push({ code: "invalid_option", field: "options", message: "YouTube option categoryId must be a string." });
    }
    if (options.tags !== undefined && !(Array.isArray(options.tags) && options.tags.every((t) => typeof t === "string"))) {
      issues.push({ code: "invalid_option", field: "options", message: "YouTube option tags must be a list of strings." });
    }
    return issues;
  }

  return {
    network: "youtube",
    capabilities,
    scopes: YOUTUBE_SCOPES,

    getAuthorizationUrl(request) {
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("state", request.state);
      if (request.codeChallenge) {
        url.searchParams.set("code_challenge", request.codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }
      return url;
    },

    exchangeCode: (request) =>
      guard("youtube", async () => {
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code: request.code,
            grant_type: "authorization_code",
            redirect_uri: request.redirectUri,
            code_verifier: request.codeVerifier,
          },
          "exchange",
        );
        return tokensFromResponse(http.now(), body);
      }),

    refreshTokens: (tokens) =>
      guard("youtube", async () => {
        if (!tokens.refreshToken) throw fail("youtube", "auth_expired", "YouTube connection has no refresh token; reconnect it.");
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: "refresh_token",
            refresh_token: tokens.refreshToken,
          },
          "refresh",
        );
        return tokensFromResponse(http.now(), body, tokens);
      }),

    listAccounts: (context) =>
      guard("youtube", async () => {
        const body = await getJson(context, `${API}/channels?part=snippet&mine=true`, "could not list channels");
        const items = Array.isArray(body.items) ? body.items : [];
        const accounts: ConnectedAccount[] = [];
        for (const item of items) {
          if (!isRecord(item)) continue;
          const id = str(item.id);
          if (!id) continue;
          const snippet = isRecord(item.snippet) ? item.snippet : {};
          const thumbnails = isRecord(snippet.thumbnails) ? snippet.thumbnails : {};
          const thumb = isRecord(thumbnails.default) ? thumbnails.default : {};
          const handle = str(snippet.customUrl);
          const avatarUrl = str(thumb.url);
          accounts.push({
            network: "youtube",
            kind: "channel",
            remoteId: id,
            displayName: str(snippet.title) ?? "YouTube channel",
            ...(handle !== undefined ? { handle } : {}),
            ...(avatarUrl !== undefined ? { avatarUrl } : {}),
          });
        }
        return accounts;
      }),

    revoke: (tokens: AuthTokens) =>
      guard("youtube", async () => {
        // Revoking the refresh token also revokes its access tokens.
        const response = await send(http, REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken }),
        });
        await response.body?.cancel().catch(() => undefined);
        // 400 means the token is already invalid, which is what we wanted.
        if (response.ok || response.status === 400) return;
        throw errorFromResponse(http, response, { message: `could not revoke the token (HTTP ${response.status}).` });
      }),

    validate,
    publish: (context, request) => guard("youtube", () => publish(context, request)),
    getPublishStatus: (context, id) => guard("youtube", () => getPublishStatus(context, id)),
    fetchPostMetrics: (context, remotePostIds) =>
      guard("youtube", async () =>
        (await videos(context, remotePostIds, "statistics")).map(metricsOf).filter((m): m is PostMetrics => m !== undefined),
      ),

    fetchAccountMetrics: (context, account) =>
      guard("youtube", async () => {
        const query = new URLSearchParams({ part: "statistics", id: account.remoteId });
        const body = await getJson(context, `${API}/channels?${query}`, "could not read the channel");
        const channel: unknown = Array.isArray(body.items) ? body.items[0] : undefined;
        const statistics = isRecord(channel) && isRecord(channel.statistics) ? channel.statistics : {};
        // A channel can hide its subscriber count; then there is no number to show.
        const followers = statistics.hiddenSubscriberCount === true ? undefined : num(statistics.subscriberCount);
        return { remoteAccountId: account.remoteId, fetchedAt: http.now(), ...(followers !== undefined ? { followers } : {}) };
      }),

    listRecentPosts: (context, account, limit) => guard("youtube", () => listRecentPosts(context, account, limit)),
    commentsScope: YOUTUBE_COMMENTS_SCOPE,
    listRecentComments: (context, account, limit) => guard("youtube", () => listRecentComments(context, account, limit)),
    commentScope: YOUTUBE_COMMENTS_SCOPE,
    commentOnPost: (context, _account, remotePostId, text) => guard("youtube", () => commentOnPost(context, remotePostId, text)),
    searchPosts: (context, search) => guard("youtube", () => searchPosts(context, search)),
  };
}
