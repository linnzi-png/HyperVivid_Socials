/**
 * TikTok adapter: Login Kit (web) + Content Posting API, Direct Post via FILE_UPLOAD.
 *
 * Sources (checked 2026-12-02):
 * - https://developers.tiktok.com/doc/login-kit-web
 * - https://developers.tiktok.com/docs/en/login-kit-desktop (PKCE: hex SHA-256, desktop/mobile only)
 * - https://developers.tiktok.com/doc/oauth-user-access-token-management
 * - https://developers.tiktok.com/docs/en/oauth-get-a-user-access-token
 * - https://developers.tiktok.com/docs/en/oauth-refresh-a-user-access-token
 * - https://developers.tiktok.com/docs/en/oauth-revoke-a-user-access-token
 * - https://developers.tiktok.com/docs/en/tiktok-api-v2-get-user-info
 * - https://developers.tiktok.com/bulletin/user-info-scope-migration
 * - https://developers.tiktok.com/docs/en/tiktok-api-v2-error-handling
 * - https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 * - https://developers.tiktok.com/docs/en/content-posting-api-reference-query-creator-info
 * - https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
 * - https://developers.tiktok.com/docs/en/content-posting-api-reference-get-video-status
 *
 * Notes from the docs that shape this file:
 * - PKCE is documented only for desktop and mobile apps, and TikTok wants the
 *   challenge hex-encoded rather than RFC 7636 base64url. The web flow documents
 *   no PKCE, so this adapter sends none and ignores codeChallenge/codeVerifier.
 * - `username` needs user.info.profile, which we do not request, so accounts
 *   have no handle.
 * - Unaudited apps may only post SELF_ONLY; creator_info's
 *   privacy_level_options is the source of truth and we never widen visibility.
 * - TikTok has no idempotency key, so a retried publish can post twice.
 */

import { CAPABILITIES, formatNotBuilt } from "../capabilities";
import type { PublisherErrorCode } from "../errors";
import type {
  AdapterContext,
  AuthTokens,
  ConnectedAccount,
  PublishRequest,
  PublishResult,
  PublisherAdapter,
  PostMetrics,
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
  readChunks,
  readJson,
  send,
  uncertainOutcome,
  str,
  tokensFromResponse,
  type Http,
  type OAuthAppConfig,
} from "./shared";

export const TIKTOK_SCOPES = ["user.info.basic", "user.info.stats", "video.upload", "video.publish", "video.list"] as const;

const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const API = "https://open.tiktokapis.com/v2";
const TOKEN_URL = `${API}/oauth/token/`;
const REVOKE_URL = `${API}/oauth/revoke/`;

/** Media transfer guide: each chunk at least 5 MB and at most 64 MB; the last may be up to 128 MB. */
export const TIKTOK_MIN_CHUNK_BYTES = 5 * 1024 * 1024;
/**
 * Files up to this size go up in a single chunk (chunk_size = video_size).
 * The docs say "64 MB" without saying 10^6 or 2^20, so we use the smaller reading.
 */
export const TIKTOK_MAX_SINGLE_CHUNK_BYTES = 64_000_000;
/** Chunk size for larger files: inside 5-64 MB under either reading, so the last chunk stays under 2x this (< 128 MB). */
export const TIKTOK_CHUNK_BYTES = 16 * 1024 * 1024;
export const TIKTOK_MAX_CHUNKS = 1000;
export const TIKTOK_MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
const TIKTOK_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const MAX_TITLE_UTF16 = 2200;
const CHUNK_ATTEMPTS = 3;
const STATUS_CHECK_AFTER_MS = 10_000;
/** Most videos one list or query call may ask for. */
const VIDEO_PAGE = 20;
const METRIC_FIELDS = "id,like_count,comment_count,share_count,view_count";
const VIDEO_FIELDS = `${METRIC_FIELDS},create_time,cover_image_url,share_url,title,video_description`;

export type TikTokPrivacyLevel = "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY";

const PRIVACY_FOR: Readonly<Record<Visibility, TikTokPrivacyLevel | undefined>> = {
  public: "PUBLIC_TO_EVERYONE",
  followers: "FOLLOWER_OF_CREATOR",
  private: "SELF_ONLY",
  unlisted: undefined,
};

export interface TikTokChunkPlan {
  readonly videoSize: number;
  readonly chunkSize: number;
  readonly totalChunkCount: number;
  /** Byte length of each chunk, in upload order. The last one absorbs the remainder. */
  readonly chunkLengths: readonly number[];
}

/**
 * Chunking per the media transfer guide: total_chunk_count = floor(video_size / chunk_size),
 * trailing bytes merge into the last chunk, files of 64 MB or less go up whole.
 */
export function planTikTokChunks(videoSize: number): TikTokChunkPlan {
  if (!Number.isInteger(videoSize) || videoSize <= 0) throw new RangeError("video size must be a positive integer");
  if (videoSize > TIKTOK_MAX_VIDEO_BYTES) throw new RangeError("video is larger than TikTok's 4 GB limit");
  if (videoSize <= TIKTOK_MAX_SINGLE_CHUNK_BYTES) {
    return { videoSize, chunkSize: videoSize, totalChunkCount: 1, chunkLengths: [videoSize] };
  }
  const chunkSize = TIKTOK_CHUNK_BYTES;
  const totalChunkCount = Math.floor(videoSize / chunkSize);
  const chunkLengths = Array.from({ length: totalChunkCount }, (_, i) =>
    i === totalChunkCount - 1 ? videoSize - chunkSize * (totalChunkCount - 1) : chunkSize,
  );
  return { videoSize, chunkSize, totalChunkCount, chunkLengths };
}

interface TikTokOptions {
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  brandContentToggle?: boolean;
  brandOrganicToggle?: boolean;
  isAigc?: boolean;
  videoCoverTimestampMs?: number;
  /** A clip from TikTok's Commercial Music Library (its song_clip_id) to add to the video. */
  musicSoundId?: string;
}

/** A song_clip_id is a long number, sent as text. "-1" means TikTok has no such clip. */
const MUSIC_SOUND_ID = /^[0-9]{1,32}$/;

const BOOLEAN_OPTIONS = [
  "disableComment",
  "disableDuet",
  "disableStitch",
  "brandContentToggle",
  "brandOrganicToggle",
  "isAigc",
] as const;

function readOptions(options: PublishRequest["options"]): TikTokOptions {
  const out: TikTokOptions = {};
  if (!options) return out;
  for (const key of BOOLEAN_OPTIONS) {
    if (typeof options[key] === "boolean") out[key] = options[key];
  }
  if (typeof options.videoCoverTimestampMs === "number") out.videoCoverTimestampMs = options.videoCoverTimestampMs;
  if (typeof options.musicSoundId === "string" && MUSIC_SOUND_ID.test(options.musicSoundId)) out.musicSoundId = options.musicSoundId;
  return out;
}

/** Plain words for TikTok errors whose own text does not say what to do. */
const PLAIN_MESSAGES: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts:
    "Until TikTok approves Amplivid, it can only post to a TikTok account that is set to private. In the TikTok app go to Settings and privacy, Privacy, and turn on Private account, then post again",
};

/** Maps a TikTok API error code (error.code) to ours. Unknown codes fall back to the HTTP status. */
function codeForTikTokError(remoteCode: string | undefined): PublisherErrorCode | undefined {
  switch (remoteCode) {
    case "access_token_invalid":
      return "auth_expired";
    case "scope_not_authorized":
    case "scope_permission_missed":
    case "unaudited_client_can_only_post_to_private_accounts":
    case "url_ownership_unverified":
    case "spam_risk_user_banned_from_posting":
      return "permission_missing";
    case "rate_limit_exceeded":
    case "spam_risk_too_many_posts":
    case "reached_active_user_cap":
      return "rate_limited";
    case "privacy_level_option_mismatch":
    case "invalid_param":
    case "invalid_params":
      return "validation_failed";
    case "invalid_file_upload":
      return "media_rejected";
    case "internal_error":
      return "network_unavailable";
    default:
      return undefined;
  }
}

/** Maps data.fail_reason from the status endpoint. */
function codeForFailReason(reason: string | undefined): PublisherErrorCode {
  switch (reason) {
    case "file_format_check_failed":
    case "duration_check_failed":
    case "frame_rate_check_failed":
    case "picture_size_check_failed":
    case "video_pull_failed":
    case "photo_pull_failed":
      return "media_rejected";
    case "internal":
      return "network_unavailable";
    case "auth_removed":
      return "auth_expired";
    case "spam_risk_too_many_posts":
      return "rate_limited";
    case "spam_risk_user_banned_from_posting":
      return "permission_missing";
    case "spam_risk_text":
    case "spam_risk":
      return "validation_failed";
    default:
      return "unknown";
  }
}

export function createTikTokAdapter(config: OAuthAppConfig): PublisherAdapter {
  const http = createHttp("tiktok", config);
  const capabilities = CAPABILITIES.tiktok;

  function videosOf(data: Record<string, unknown>): Record<string, unknown>[] {
    return Array.isArray(data.videos) ? data.videos.filter(isRecord) : [];
  }

  function metricsOf(video: Record<string, unknown>): PostMetrics | undefined {
    const remotePostId = str(video.id);
    if (remotePostId === undefined) return undefined;
    const views = num(video.view_count);
    const likes = num(video.like_count);
    const comments = num(video.comment_count);
    const shares = num(video.share_count);
    return {
      remotePostId,
      fetchedAt: http.now(),
      ...(views !== undefined ? { views } : {}),
      ...(likes !== undefined ? { likes } : {}),
      ...(comments !== undefined ? { comments } : {}),
      ...(shares !== undefined ? { shares } : {}),
    };
  }

  /** Calls a v2 JSON endpoint and returns `data`, mapping `error.code != "ok"` (even on HTTP 200). */
  async function api(
    context: AdapterContext,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const response = await send(http, `${API}${path}`, {
      method,
      headers: {
        Authorization: bearer(context.tokens),
        ...(method === "POST" ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });
    const json = await readJson(response);
    const record = isRecord(json) ? json : {};
    const error = isRecord(record.error) ? record.error : {};
    const remoteCode = str(error.code);
    if (response.ok && (remoteCode === undefined || remoteCode === "ok")) {
      return isRecord(record.data) ? record.data : {};
    }
    const message = PLAIN_MESSAGES[remoteCode ?? ""] ?? str(error.message) ?? `HTTP ${response.status}`;
    const code = codeForTikTokError(remoteCode) ?? (response.ok ? "unknown" : undefined);
    throw errorFromResponse(http, response, {
      code,
      message: remoteCode ? `${message} (${remoteCode})` : message,
      remoteCode,
    });
  }

  async function uploadChunks(
    uploadUrl: string,
    plan: TikTokChunkPlan,
    stream: ReadableStream<Uint8Array>,
    contentType: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    let offset = 0;
    let index = 0;
    for await (const chunk of readChunks("tiktok", stream, plan.chunkLengths)) {
      const first = offset;
      const last = offset + chunk.length - 1;
      const isLast = index === plan.totalChunkCount - 1;
      await putChunk(http, uploadUrl, chunk, contentType, `bytes ${first}-${last}/${plan.videoSize}`, isLast, signal);
      offset += chunk.length;
      index += 1;
    }
  }

  async function publish(context: AdapterContext, request: PublishRequest): Promise<PublishResult> {
    const issues = validate(request);
    if (issues.length > 0) {
      throw fail("tiktok", "validation_failed", `TikTok: ${issues.map((i) => i.message).join(" ")}`);
    }
    const media = request.media[0];
    if (!media) throw fail("tiktok", "validation_failed", "TikTok needs a video.");

    // 1. creator_info decides which privacy levels and interactions are allowed right now.
    const creator = await api(context, "POST", "/post/publish/creator_info/query/");
    const allowed = Array.isArray(creator.privacy_level_options)
      ? creator.privacy_level_options.filter((v): v is string => typeof v === "string")
      : [];
    const privacyLevel = PRIVACY_FOR[request.visibility];
    if (privacyLevel === undefined || !allowed.includes(privacyLevel)) {
      throw fail(
        "tiktok",
        "validation_failed",
        `TikTok does not allow "${request.visibility}" visibility for this account right now` +
          ` (allowed: ${allowed.length > 0 ? allowed.join(", ") : "none"}).` +
          " Apps that have not passed TikTok's content-posting audit can only post privately (SELF_ONLY).",
        { remoteCode: "privacy_level_option_mismatch" },
      );
    }
    const maxDuration = num(creator.max_video_post_duration_sec);
    if (maxDuration !== undefined && media.durationSeconds !== undefined && media.durationSeconds > maxDuration) {
      throw fail("tiktok", "media_rejected", `TikTok allows videos up to ${maxDuration} seconds for this account.`);
    }

    // 2. Start the download so we know the exact byte count before telling TikTok.
    const download = await downloadMedia(http, media, context.signal);
    let plan: TikTokChunkPlan;
    try {
      plan = planTikTokChunks(download.size);
    } catch (error) {
      await download.body.cancel().catch(() => undefined);
      throw fail("tiktok", "media_rejected", `TikTok cannot take this file: ${(error as Error).message}.`);
    }

    // 3. Initialise the Direct Post.
    const options = readOptions(request.options);
    const postInfo: Record<string, unknown> = {
      privacy_level: privacyLevel,
      title: request.caption,
      disable_comment: creator.comment_disabled === true || options.disableComment === true,
      disable_duet: creator.duet_disabled === true || options.disableDuet === true,
      disable_stitch: creator.stitch_disabled === true || options.disableStitch === true,
      brand_content_toggle: options.brandContentToggle === true,
      brand_organic_toggle: options.brandOrganicToggle === true,
      is_aigc: options.isAigc === true,
      ...(options.videoCoverTimestampMs !== undefined ? { video_cover_timestamp_ms: options.videoCoverTimestampMs } : {}),
      // As TikTok's "Add music to a post" guide gives it; Direct Post only.
      ...(options.musicSoundId !== undefined ? { music_sound_info: { music_sound_id: options.musicSoundId } } : {}),
    };
    let init: Record<string, unknown>;
    try {
      init = await api(context, "POST", "/post/publish/video/init/", {
        post_info: postInfo,
        source_info: {
          source: "FILE_UPLOAD",
          video_size: plan.videoSize,
          chunk_size: plan.chunkSize,
          total_chunk_count: plan.totalChunkCount,
        },
      });
    } catch (error) {
      await download.body.cancel().catch(() => undefined);
      throw error;
    }
    const publishId = str(init.publish_id);
    const uploadUrl = str(init.upload_url);
    if (publishId === undefined || uploadUrl === undefined) {
      await download.body.cancel().catch(() => undefined);
      throw fail("tiktok", "unknown", "TikTok did not return a publish_id and upload_url.");
    }

    // 4. Upload the chunks in order.
    await uploadChunks(uploadUrl, plan, download.body, media.mimeType, context.signal);
    return { status: "processing", remotePublishId: publishId, checkAfterMs: STATUS_CHECK_AFTER_MS };
  }

  async function getPublishStatus(context: AdapterContext, remotePublishId: string): Promise<PublishResult> {
    const data = await api(context, "POST", "/post/publish/status/fetch/", { publish_id: remotePublishId });
    const status = str(data.status);
    if (status === "PUBLISH_COMPLETE") {
      // Spelling as documented. Empty unless the post is public and passed moderation.
      const ids = Array.isArray(data.publicaly_available_post_id) ? data.publicaly_available_post_id : [];
      const first: unknown = ids[0];
      const postId = typeof first === "number" || typeof first === "string" ? String(first) : undefined;
      return { status: "published", remotePostId: postId ?? remotePublishId, publishedAt: http.now() };
    }
    if (status === "FAILED") {
      const reason = str(data.fail_reason);
      throw fail("tiktok", codeForFailReason(reason), `TikTok could not publish the video${reason ? ` (${reason})` : ""}.`, {
        remoteCode: reason,
      });
    }
    // PROCESSING_UPLOAD, PROCESSING_DOWNLOAD, SEND_TO_USER_INBOX or anything new.
    return { status: "processing", remotePublishId, checkAfterMs: STATUS_CHECK_AFTER_MS };
  }

  function validate(request: PublishRequest): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const notBuilt = formatNotBuilt("tiktok", request.format);
    if (notBuilt) issues.push({ code: "unsupported_format", field: "format", message: notBuilt });
    if (request.caption.length > MAX_TITLE_UTF16) {
      issues.push({
        code: "caption_too_long",
        field: "caption",
        message: `TikTok allows ${MAX_TITLE_UTF16} UTF-16 units in a caption; this one has ${request.caption.length} (emoji count as two).`,
      });
    }
    for (const media of request.media) {
      if (media.kind === "video" && !TIKTOK_VIDEO_TYPES.has(media.mimeType)) {
        issues.push({ code: "media_kind_mismatch", field: "media", message: "TikTok accepts MP4, MOV and WebM videos only." });
      }
      if (media.sizeBytes > TIKTOK_MAX_VIDEO_BYTES) {
        issues.push({ code: "media_kind_mismatch", field: "media", message: "TikTok accepts videos up to 4 GB." });
      }
    }
    const options = request.options ?? {};
    for (const key of BOOLEAN_OPTIONS) {
      if (options[key] !== undefined && typeof options[key] !== "boolean") {
        issues.push({ code: "invalid_option", field: "options", message: `TikTok option ${key} must be true or false.` });
      }
    }
    const cover = options.videoCoverTimestampMs;
    if (cover !== undefined && (typeof cover !== "number" || !Number.isInteger(cover) || cover < 0)) {
      issues.push({
        code: "invalid_option",
        field: "options",
        message: "TikTok option videoCoverTimestampMs must be a whole number of milliseconds.",
      });
    }
    const sound = options.musicSoundId;
    if (sound !== undefined && (typeof sound !== "string" || !MUSIC_SOUND_ID.test(sound))) {
      issues.push({ code: "invalid_option", field: "options", message: "The TikTok sound picked for this post is not one TikTok offers." });
    }
    return issues;
  }

  return {
    network: "tiktok",
    capabilities,
    scopes: TIKTOK_SCOPES,

    getAuthorizationUrl(request) {
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set("client_key", config.clientId);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", TIKTOK_SCOPES.join(","));
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      // No PKCE: TikTok documents it for desktop/mobile only, hex-encoded (see header).
      return url;
    },

    exchangeCode: (request) =>
      guard("tiktok", async () => {
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            client_key: config.clientId,
            client_secret: config.clientSecret,
            code: request.code,
            grant_type: "authorization_code",
            redirect_uri: request.redirectUri,
          },
          "exchange",
        );
        return tokensFromResponse(http.now(), body);
      }),

    refreshTokens: (tokens) =>
      guard("tiktok", async () => {
        if (!tokens.refreshToken) throw fail("tiktok", "auth_expired", "TikTok connection has no refresh token; reconnect it.");
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            client_key: config.clientId,
            client_secret: config.clientSecret,
            grant_type: "refresh_token",
            refresh_token: tokens.refreshToken,
          },
          "refresh",
        );
        // Refresh tokens rotate: the response's refresh_token replaces the old one.
        return tokensFromResponse(http.now(), body, tokens);
      }),

    listAccounts: (context) =>
      guard("tiktok", async () => {
        const data = await api(context, "GET", "/user/info/?fields=open_id,union_id,avatar_url,display_name");
        const user = isRecord(data.user) ? data.user : {};
        const openId = str(user.open_id);
        if (openId === undefined) throw fail("tiktok", "unknown", "TikTok user info had no open_id.");
        const avatarUrl = str(user.avatar_url);
        const account: ConnectedAccount = {
          network: "tiktok",
          kind: "personal",
          remoteId: openId,
          displayName: str(user.display_name) ?? "TikTok account",
          ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        };
        return [account];
      }),

    revoke: (tokens: AuthTokens) =>
      guard("tiktok", async () => {
        const response = await send(http, REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_key: config.clientId, client_secret: config.clientSecret, token: tokens.accessToken }),
        });
        const json = await readJson(response);
        const remoteCode = isRecord(json) ? str(json.error) : undefined;
        if (response.ok && remoteCode === undefined) return;
        throw errorFromResponse(http, response, {
          code: response.status >= 500 ? "network_unavailable" : response.status === 429 ? "rate_limited" : "unknown",
          message: `could not revoke the token${remoteCode ? ` (${remoteCode})` : ""}.`,
          remoteCode,
        });
      }),

    validate,
    publish: (context, request) => guard("tiktok", () => publish(context, request)),
    getPublishStatus: (context, id) => guard("tiktok", () => getPublishStatus(context, id)),
    fetchPostMetrics: (context, remotePostIds) =>
      guard("tiktok", async () => {
        const found: PostMetrics[] = [];
        for (let i = 0; i < remotePostIds.length; i += VIDEO_PAGE) {
          const data = await api(context, "POST", `/video/query/?fields=${METRIC_FIELDS}`, {
            filters: { video_ids: remotePostIds.slice(i, i + VIDEO_PAGE) },
          });
          for (const video of videosOf(data)) {
            const metrics = metricsOf(video);
            if (metrics) found.push(metrics);
          }
        }
        return found;
      }),

    fetchAccountMetrics: (context, account) =>
      guard("tiktok", async () => {
        const data = await api(context, "GET", "/user/info/?fields=open_id,follower_count");
        const user = isRecord(data.user) ? data.user : {};
        const followers = num(user.follower_count);
        return { remoteAccountId: account.remoteId, fetchedAt: http.now(), ...(followers !== undefined ? { followers } : {}) };
      }),

    // TikTok lists public videos only, newest first.
    listRecentPosts: (context, _account, limit) =>
      guard("tiktok", async () => {
        const posts: RemotePost[] = [];
        let cursor: number | undefined;
        while (posts.length < limit) {
          const data = await api(context, "POST", `/video/list/?fields=${VIDEO_FIELDS}`, {
            max_count: Math.min(VIDEO_PAGE, limit - posts.length),
            ...(cursor !== undefined ? { cursor } : {}),
          });
          const videos = videosOf(data);
          for (const video of videos) {
            const metrics = metricsOf(video);
            if (!metrics) continue;
            const title = str(video.title) ?? str(video.video_description);
            const url = str(video.share_url);
            const thumbnailUrl = str(video.cover_image_url);
            const created = num(video.create_time);
            posts.push({
              remotePostId: metrics.remotePostId,
              metrics,
              ...(title !== undefined ? { title } : {}),
              ...(url !== undefined ? { url } : {}),
              ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
              ...(created !== undefined ? { publishedAt: new Date(created * 1000) } : {}),
            });
          }
          const next = num(data.cursor);
          if (data.has_more !== true || next === undefined || videos.length === 0) break;
          cursor = next;
        }
        return posts.slice(0, limit);
      }),
  };
}

/** PUTs one chunk, retrying the same chunk on 5xx or a dropped connection as the guide advises. */
async function putChunk(
  http: Http,
  uploadUrl: string,
  chunk: Uint8Array<ArrayBuffer>,
  contentType: string,
  contentRange: string,
  isLast: boolean,
  signal: AbortSignal | undefined,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CHUNK_ATTEMPTS; attempt++) {
    let response: Response;
    try {
      response = await send(http, uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": contentType, "Content-Range": contentRange },
        body: chunk,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
      continue;
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 201 || response.status === 200 || (!isLast && response.status === 206)) return;
    if (response.status >= 500) {
      lastError = errorFromResponse(http, response, { message: `upload of ${contentRange} failed (HTTP ${response.status}).` });
      continue;
    }
    const message =
      response.status === 403
        ? "the upload URL expired before the video finished uploading."
        : response.status === 416
          ? `TikTok's upload progress did not match ${contentRange}.`
          : `upload of ${contentRange} was refused (HTTP ${response.status}).`;
    throw errorFromResponse(http, response, {
      code: response.status === 403 ? "network_unavailable" : response.status === 429 ? "rate_limited" : "unknown",
      message,
    });
  }
  const error = lastError instanceof Error ? lastError : fail("tiktok", "network_unavailable", "TikTok: chunk upload failed.");
  // The last chunk completes the post, so if its answer was lost TikTok may already be publishing it.
  throw isLast ? uncertainOutcome(error) : error;
}
