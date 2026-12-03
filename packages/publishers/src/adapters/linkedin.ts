/**
 * LinkedIn adapter: OAuth 2.0 authorization code flow + Sign In with LinkedIn
 * (OpenID Connect) + the versioned REST Posts and Images APIs, posting as the
 * member (w_member_social).
 *
 * Sources (checked 2026-12-02):
 * - https://learn.microsoft.com/en-us/linkedin/marketing/versioning (view li-lms-2026-11: latest 202611)
 * - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 * - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 * - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/vector-asset-api (image PUT)
 * - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 * - https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin
 * - https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2
 * - https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 * - https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens
 * - https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/error-handling
 *
 * Notes from the docs that shape this file:
 * - No PKCE: the web authorization-code flow documents none, so codeChallenge is ignored.
 * - Refresh tokens are issued only to approved partners; without one, refresh
 *   fails with auth_expired and the user reconnects (tokens last 60 days).
 * - w_member_social is write-only for the versioned API, so we cannot read
 *   posts or images back. Text and image posts are created synchronously.
 * - Posting to company pages needs w_organization_social, which we do not
 *   request, so validate() rejects organization accounts for now.
 * - The token revoke endpoint (https://www.linkedin.com/oauth/v2/revoke) is
 *   NOT documented on Microsoft Learn; revoke() uses it on a best-effort basis.
 * - The post URL pattern (linkedin.com/feed/update/{urn}/) is not in these docs either.
 */

import { CAPABILITIES } from "../capabilities";
import type { PublisherErrorCode } from "../errors";
import type {
  AdapterContext,
  AuthTokens,
  ConnectedAccount,
  PublishRequest,
  PublishResult,
  PublisherAdapter,
  ValidationIssue,
} from "../types";
import {
  bearer,
  createHttp,
  downloadMedia,
  errorFromResponse,
  fail,
  guard,
  isRecord,
  notBuiltYet,
  oauthForm,
  readJson,
  send,
  uncertainOutcome,
  str,
  tokensFromResponse,
  type OAuthAppConfig,
} from "./shared";

export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social"] as const;

/** Versioned API month (YYYYMM). 202611 is the latest listed on 2026-12-02; each version is supported at least a year. */
export const LINKEDIN_API_VERSION = "202611";

const AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const REVOKE_URL = "https://www.linkedin.com/oauth/v2/revoke";
const USERINFO_URL = "https://api.linkedin.com/v2/userinfo";
const REST = "https://api.linkedin.com/rest";
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif"]);
const SUPPORTED_FORMATS = new Set(["text", "link", "image"]);

/**
 * Escapes the little text format's reserved characters so the caption posts as
 * plain text. "#" before a letter or digit is kept, so hashtags still work.
 */
export function escapeLinkedInCommentary(text: string): string {
  return text.replace(/[|{}@[\]()<>#\\*_~]/g, (char, offset: number, whole: string) => {
    if (char === "#" && /[\p{L}\p{N}]/u.test(whole.charAt(offset + 1))) return char;
    return `\\${char}`;
  });
}

function authorUrn(request: PublishRequest): string {
  const id = request.account.remoteId;
  if (id.startsWith("urn:li:")) return id;
  return request.account.kind === "organization" ? `urn:li:organization:${id}` : `urn:li:person:${id}`;
}

export function createLinkedInAdapter(config: OAuthAppConfig): PublisherAdapter {
  const http = createHttp("linkedin", config);
  const capabilities = CAPABILITIES.linkedin;

  function restHeaders(tokens: AuthTokens): Record<string, string> {
    return {
      Authorization: bearer(tokens),
      "LinkedIn-Version": LINKEDIN_API_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json",
    };
  }

  /** LinkedIn errors look like { status, serviceErrorCode, code?, message }. */
  async function apiError(response: Response, what: string) {
    const json = await readJson(response);
    const body = isRecord(json) ? json : {};
    const message = str(body.message);
    const remoteCode = str(body.code) ?? (body.serviceErrorCode !== undefined ? String(body.serviceErrorCode) : undefined);
    let code: PublisherErrorCode | undefined;
    if (message && /duplicate/i.test(message)) code = "duplicate";
    else if (response.status === 409) code = "network_unavailable"; // write conflict: retry
    else if (response.status === 422) code = "validation_failed";
    return errorFromResponse(http, response, {
      code,
      message: `${what}${message ? `: ${message}` : ` (HTTP ${response.status})`}.`,
      remoteCode,
    });
  }

  async function uploadImage(context: AdapterContext, request: PublishRequest, owner: string): Promise<string> {
    const media = request.media[0];
    if (!media) throw fail("linkedin", "validation_failed", "LinkedIn image posts need an image.");

    const initResponse = await send(http, `${REST}/images?action=initializeUpload`, {
      method: "POST",
      headers: restHeaders(context.tokens),
      body: JSON.stringify({ initializeUploadRequest: { owner } }),
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (!initResponse.ok) throw await apiError(initResponse, "could not start the image upload");
    const json = await readJson(initResponse);
    const value = isRecord(json) && isRecord(json.value) ? json.value : {};
    const uploadUrl = str(value.uploadUrl);
    const image = str(value.image);
    if (!uploadUrl || !image) throw fail("linkedin", "unknown", "LinkedIn did not return an image upload URL.");

    const download = await downloadMedia(http, media, context.signal);
    const bytes = new Uint8Array(await new Response(download.body).arrayBuffer());
    const put = await send(http, uploadUrl, {
      method: "PUT",
      headers: { Authorization: bearer(context.tokens), "Content-Type": media.mimeType },
      body: bytes,
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (!put.ok) {
      if (put.status === 400 || put.status === 415) {
        throw errorFromResponse(http, put, { code: "media_rejected", message: `LinkedIn rejected the image (HTTP ${put.status}).` });
      }
      throw await apiError(put, "the image upload failed");
    }
    await put.body?.cancel().catch(() => undefined);
    return image;
  }

  async function publish(context: AdapterContext, request: PublishRequest): Promise<PublishResult> {
    const issues = validate(request);
    if (issues.length > 0) throw fail("linkedin", "validation_failed", `LinkedIn: ${issues.map((i) => i.message).join(" ")}`);

    const author = authorUrn(request);
    const post: Record<string, unknown> = {
      author,
      commentary: escapeLinkedInCommentary(request.caption),
      visibility: request.visibility === "followers" ? "CONNECTIONS" : "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    };

    if (request.format === "image") {
      const image = await uploadImage(context, request, author);
      const altText = request.media[0]?.altText;
      post.content = { media: { id: image, ...(altText ? { altText } : {}) } };
    } else if (request.format === "link" && request.link) {
      // The Posts API does not scrape the URL; title is ours to supply.
      post.content = { article: { source: request.link, title: request.title?.trim() || request.link } };
    }

    let response: Response;
    try {
      response = await send(http, `${REST}/posts`, {
        method: "POST",
        headers: restHeaders(context.tokens),
        body: JSON.stringify(post),
        ...(context.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      throw uncertainOutcome(error);
    }
    if (!response.ok) throw uncertainOutcome(await apiError(response, "could not create the post"));
    await response.body?.cancel().catch(() => undefined);
    const postUrn = response.headers.get("x-restli-id");
    if (!postUrn) throw fail("linkedin", "unknown", "LinkedIn created the post but returned no x-restli-id.");
    return { status: "published", remotePostId: postUrn, url: postUrl(postUrn), publishedAt: http.now() };
  }

  function validate(request: PublishRequest): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    if (!SUPPORTED_FORMATS.has(request.format)) {
      issues.push({
        code: "unsupported_format",
        field: "format",
        message: `Amplivid can post text, link and single-image posts to LinkedIn for now; ${request.format} posts are not built yet.`,
      });
    }
    if (request.account.kind === "organization") {
      issues.push({
        code: "unsupported_account_kind",
        field: "account",
        message: "Posting to LinkedIn company pages is not available yet; post to your personal profile instead.",
      });
    }
    if (request.format === "link" && !request.link) {
      issues.push({ code: "invalid_option", field: "options", message: "A LinkedIn link post needs a link." });
    }
    if (request.format === "image") {
      for (const media of request.media) {
        if (media.kind === "image" && !IMAGE_TYPES.has(media.mimeType)) {
          issues.push({ code: "media_kind_mismatch", field: "media", message: "LinkedIn accepts JPG, PNG and GIF images only." });
        }
      }
    }
    if ((request.format === "text" || request.format === "link") && request.media.length > 0) {
      issues.push({ code: "too_many_media", field: "media", message: `A LinkedIn ${request.format} post cannot carry media.` });
    }
    return issues;
  }

  return {
    network: "linkedin",
    capabilities,
    scopes: LINKEDIN_SCOPES,

    getAuthorizationUrl(request) {
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      url.searchParams.set("scope", LINKEDIN_SCOPES.join(" "));
      return url;
    },

    exchangeCode: (request) =>
      guard("linkedin", async () => {
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            grant_type: "authorization_code",
            code: request.code,
            client_id: config.clientId,
            client_secret: config.clientSecret,
            redirect_uri: request.redirectUri,
          },
          "exchange",
        );
        return tokensFromResponse(http.now(), body);
      }),

    refreshTokens: (tokens) =>
      guard("linkedin", async () => {
        if (!tokens.refreshToken) {
          throw fail("linkedin", "auth_expired", "LinkedIn does not issue refresh tokens to this app; reconnect the account.");
        }
        const body = await oauthForm(
          http,
          TOKEN_URL,
          {
            grant_type: "refresh_token",
            refresh_token: tokens.refreshToken,
            client_id: config.clientId,
            client_secret: config.clientSecret,
          },
          "refresh",
        );
        return tokensFromResponse(http.now(), body, tokens);
      }),

    listAccounts: (context) =>
      guard("linkedin", async () => {
        const response = await send(http, USERINFO_URL, {
          method: "GET",
          headers: { Authorization: bearer(context.tokens) },
          ...(context.signal ? { signal: context.signal } : {}),
        });
        if (!response.ok) throw await apiError(response, "could not read the member profile");
        const json = await readJson(response);
        const info = isRecord(json) ? json : {};
        const sub = str(info.sub);
        if (!sub) throw fail("linkedin", "unknown", "LinkedIn userinfo had no sub.");
        const name = str(info.name) ?? [str(info.given_name), str(info.family_name)].filter(Boolean).join(" ");
        const avatarUrl = str(info.picture);
        const account: ConnectedAccount = {
          network: "linkedin",
          kind: "personal",
          remoteId: `urn:li:person:${sub}`,
          displayName: name || "LinkedIn member",
          ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        };
        return [account];
      }),

    revoke: (tokens: AuthTokens) =>
      guard("linkedin", async () => {
        const response = await send(http, REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, token: tokens.accessToken }),
        });
        await response.body?.cancel().catch(() => undefined);
        if (response.ok || response.status === 400 || response.status === 401) return;
        throw errorFromResponse(http, response, { message: `could not revoke the token (HTTP ${response.status}).` });
      }),

    validate,
    publish: (context, request) => guard("linkedin", () => publish(context, request)),
    // Text and image posts are created synchronously and w_member_social cannot
    // read them back, so a post id is already final.
    getPublishStatus: (_context, remotePublishId) =>
      Promise.resolve({ status: "published", remotePostId: remotePublishId, url: postUrl(remotePublishId), publishedAt: http.now() }),
    fetchPostMetrics: () => notBuiltYet("linkedin"),
    fetchAccountMetrics: () => notBuiltYet("linkedin"),
  };
}

function postUrl(urn: string): string {
  return `https://www.linkedin.com/feed/update/${urn}/`;
}
