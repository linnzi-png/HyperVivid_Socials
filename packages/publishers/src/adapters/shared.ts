/**
 * Helpers shared by the network adapters: HTTP calls that never throw anything
 * but a PublisherError, OAuth token requests, Retry-After parsing, and reading
 * a media download in exact-size chunks.
 *
 * Web-standard only (fetch, URL, crypto.subtle, streams): no Node built-ins.
 */

import { PublisherError, isPublisherError, type PublisherErrorCode } from "../errors";
import type { AuthTokens, MediaAsset, NetworkId } from "../types";

/** What every OAuth-based adapter factory takes. */
export interface OAuthAppConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Injected for tests; defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests; defaults to the system clock. */
  readonly now?: () => Date;
}

/** The resolved runtime an adapter works with. */
export interface Http {
  readonly network: NetworkId;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
}

export function createHttp(network: NetworkId, config: OAuthAppConfig): Http {
  const fetchFn = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return { network, fetch: fetchFn, now: config.now ?? (() => new Date()) };
}

// ---------------------------------------------------------------------------
// Small parsing helpers

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

/** Splits a granted-scope string. Networks differ (space or comma), so accept both. */
export function parseScopes(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(/[\s,]+/).filter((s) => s.length > 0);
}

export function expiryFrom(now: Date, seconds: unknown): Date | undefined {
  const s = num(seconds);
  return s === undefined ? undefined : new Date(now.getTime() + s * 1000);
}

/** Retry-After is either delta-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: Date): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now.getTime());
}

export async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Errors

export function fail(
  network: NetworkId,
  code: PublisherErrorCode,
  message: string,
  extra: { retryAfterMs?: number | undefined; remoteCode?: string | undefined; cause?: unknown } = {},
): PublisherError {
  return new PublisherError({ network, code, message, ...extra });
}

/** The default mapping from an HTTP status, used when the body says nothing more specific. */
export function codeForStatus(status: number): PublisherErrorCode {
  if (status === 401) return "auth_expired";
  if (status === 403) return "permission_missing";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "network_unavailable";
  if (status >= 400) return "validation_failed";
  return "unknown";
}

export function errorFromResponse(
  http: Http,
  response: Response,
  details: { code?: PublisherErrorCode | undefined; message?: string | undefined; remoteCode?: string | undefined } = {},
): PublisherError {
  const code = details.code ?? codeForStatus(response.status);
  const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), http.now());
  const name = displayName(http.network);
  const message = details.message ?? `${name} returned HTTP ${response.status}.`;
  return fail(http.network, code, message.startsWith(name) ? message : `${name}: ${message}`, {
    retryAfterMs,
    remoteCode: details.remoteCode,
  });
}

/** Runs an adapter method so that nothing but a PublisherError can escape it. */
export async function guard<T>(network: NetworkId, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isPublisherError(error)) throw error;
    throw fail(network, "unknown", `${displayName(network)}: unexpected error: ${errorText(error)}`, { cause: error });
  }
}

export function notBuiltYet(network: NetworkId): Promise<never> {
  return Promise.reject(fail(network, "unknown", "Not built yet"));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function displayName(network: NetworkId): string {
  switch (network) {
    case "tiktok":
      return "TikTok";
    case "youtube":
      return "YouTube";
    case "linkedin":
      return "LinkedIn";
    case "instagram":
      return "Instagram";
    case "facebook":
      return "Facebook";
  }
}

// ---------------------------------------------------------------------------
// HTTP

/** fetch, with transport failures (DNS, reset, abort) mapped to network_unavailable. */
export async function send(http: Http, input: string | URL, init: RequestInit): Promise<Response> {
  try {
    return await http.fetch(input, init);
  } catch (error) {
    if (isPublisherError(error)) throw error;
    const aborted = error instanceof Error && error.name === "AbortError";
    throw fail(
      http.network,
      "network_unavailable",
      `${displayName(http.network)}: ${aborted ? "request aborted" : "could not reach the network"} (${errorText(error)}).`,
      { cause: error },
    );
  }
}

/**
 * For the request that makes a post live. If it fails in transit or with a
 * server error, the network may still have created the post, and none of the
 * networks accept an idempotency key, so a retry could post twice. Such
 * failures become outcome_unknown, which is never retried automatically.
 */
export function uncertainOutcome(error: unknown): unknown {
  if (!isPublisherError(error) || error.code !== "network_unavailable") return error;
  const name = displayName(error.network);
  return fail(
    error.network,
    "outcome_unknown",
    `${error.message} The post may have gone up anyway, so Amplivid will not retry it on its own. Check ${name} before posting again.`,
    { remoteCode: error.remoteCode, cause: error },
  );
}

export function bearer(tokens: AuthTokens): string {
  return `Bearer ${tokens.accessToken}`;
}

/**
 * POSTs an OAuth form to a token/revoke endpoint and returns the JSON body.
 * Token endpoints report problems as { error, error_description }, sometimes
 * with HTTP 200 (TikTok), so the body is checked as well as the status.
 */
export async function oauthForm(
  http: Http,
  url: string,
  params: Record<string, string | undefined>,
  phase: "exchange" | "refresh",
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, value);
  }
  const response = await send(http, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const json = await readJson(response);
  const record = isRecord(json) ? json : {};
  const remoteCode = str(record.error);
  if (response.ok && remoteCode === undefined) return record;

  const description = str(record.error_description) ?? str(record.message);
  const what = phase === "exchange" ? "could not connect the account" : "could not refresh the connection";
  const message = `${what}${remoteCode ? ` (${remoteCode}${description ? `: ${description}` : ""})` : ` (HTTP ${response.status})`}.`;
  if (response.status === 429) throw errorFromResponse(http, response, { code: "rate_limited", message, remoteCode });
  if (response.status >= 500) {
    throw errorFromResponse(http, response, { code: "network_unavailable", message, remoteCode });
  }
  // Bad client credentials are our configuration problem, not the user's.
  const code: PublisherErrorCode =
    remoteCode === "invalid_client" || remoteCode === "unauthorized_client" ? "unknown" : "auth_expired";
  throw errorFromResponse(http, response, { code, message, remoteCode });
}

export function tokensFromResponse(
  now: Date,
  body: Record<string, unknown>,
  fallback?: AuthTokens,
): AuthTokens {
  const accessToken = str(body.access_token);
  if (accessToken === undefined) {
    throw new Error("token response had no access_token");
  }
  const refreshToken = str(body.refresh_token) ?? fallback?.refreshToken;
  const expiresAt = expiryFrom(now, body.expires_in);
  const refreshExpiresAt = expiryFrom(now, body.refresh_token_expires_in ?? body.refresh_expires_in) ?? fallback?.refreshExpiresAt;
  const granted = parseScopes(body.scope);
  const tokens: AuthTokens = {
    accessToken,
    scopes: granted.length > 0 ? granted : (fallback?.scopes ?? []),
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(refreshExpiresAt !== undefined ? { refreshExpiresAt } : {}),
  };
  return tokens;
}

// ---------------------------------------------------------------------------
// PKCE

/** RFC 7636 S256 code challenge (base64url, no padding) for a code verifier. */
export async function s256CodeChallenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------------
// Media

export interface Download {
  readonly body: ReadableStream<Uint8Array>;
  /** Content-Length from the storage server when given, else MediaAsset.sizeBytes. */
  readonly size: number;
  readonly contentType: string;
}

/** Starts downloading a media file from our storage (a signed URL). */
export async function downloadMedia(http: Http, media: MediaAsset, signal?: AbortSignal): Promise<Download> {
  const response = await send(http, media.url, { method: "GET", ...(signal ? { signal } : {}) });
  if (!response.ok || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    const code: PublisherErrorCode = response.status >= 500 || response.status === 429 ? "network_unavailable" : "unknown";
    throw fail(http.network, code, `Could not download media ${media.id} from storage (HTTP ${response.status}).`);
  }
  const length = num(response.headers.get("content-length"));
  return {
    body: response.body,
    size: length !== undefined && length > 0 ? length : media.sizeBytes,
    contentType: media.mimeType,
  };
}

/**
 * Reads a stream as consecutive chunks of exactly the given sizes. Fails with
 * media_rejected if the stream is shorter or longer than the sizes add up to.
 */
export async function* readChunks(
  network: NetworkId,
  stream: ReadableStream<Uint8Array>,
  sizes: readonly number[],
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  let pending: Uint8Array = new Uint8Array(0);
  try {
    for (const size of sizes) {
      const chunk = new Uint8Array(size);
      let filled = 0;
      while (filled < size) {
        if (pending.length === 0) {
          const { done, value } = await reader.read();
          if (done) throw fail(network, "media_rejected", "The media file is shorter than its stated size.");
          pending = value;
          continue;
        }
        const take = Math.min(size - filled, pending.length);
        chunk.set(pending.subarray(0, take), filled);
        filled += take;
        pending = pending.subarray(take);
      }
      yield chunk;
    }
    if (pending.length > 0) throw fail(network, "media_rejected", "The media file is longer than its stated size.");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > 0) throw fail(network, "media_rejected", "The media file is longer than its stated size.");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
