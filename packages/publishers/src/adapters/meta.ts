/**
 * What the Instagram and Facebook adapters share: the Graph API version, form
 * and query calls, and the Graph error shape.
 *
 * Sources (checked 2026-12-10):
 * - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes.md
 *   (error body: { error: { message, type, code, error_subcode, is_transient, error_user_msg, fbtrace_id } })
 * - https://developers.facebook.com/docs/graph-api/reference/page/photos/ and .../page/videos/ (error tables)
 *
 * The general Graph codes below (190 expired token; 4, 17, 32, 613 rate
 * limits; 10 and 200-299 permissions; 1 and 2 temporary; 506 duplicate) are the
 * long-standing ones from Meta's "Handle errors" guide. That guide was not
 * re-read on 2026-12-10, so treat those rows as unverified until a live call.
 */

import type { PublisherError, PublisherErrorCode } from "../errors";
import { errorFromResponse, isRecord, num, readJson, send, str, type Http } from "./shared";

/** One pinned Graph version for Instagram and Facebook. v27.0 is the version in the Unified Login guides (2026-12-12). */
export const META_GRAPH_VERSION = "v27.0";

/** Graph object ids are digits, with an underscore in Page post ids ({page}_{post}). */
export function isGraphId(value: string): boolean {
  return /^\d+(_\d+)?$/.test(value);
}

export function graphErrorCode(code: number | undefined, subcode: number | undefined, transient: boolean): PublisherErrorCode | undefined {
  if (code === undefined) return transient ? "network_unavailable" : undefined;
  if (code === 190 || code === 102 || code === 463 || code === 467) return "auth_expired";
  if (code === 9 && subcode === 2207042) return "rate_limited"; // Instagram daily publishing limit
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80001) return "rate_limited";
  if (code === 25 || code === 10 || code === 3 || (code >= 200 && code <= 299)) return "permission_missing";
  if (code === 506) return "duplicate";
  if (code === 324 || code === 389 || code === 382 || code === 352 || code === 6000 || code === 6001) return "media_rejected";
  if (code >= 36000 && code <= 36999) return "media_rejected"; // Instagram media checks
  if (code === 1 || code === 2 || transient) return "network_unavailable";
  return undefined;
}

/** Turns a failed Graph response into a PublisherError, reading the error body when there is one. */
export async function graphError(http: Http, response: Response, what: string): Promise<PublisherError> {
  const json = await readJson(response);
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const code = num(error.code);
  const subcode = num(error.error_subcode);
  const message = str(error.error_user_msg) ?? str(error.message);
  return errorFromResponse(http, response, {
    code: graphErrorCode(code, subcode, error.is_transient === true),
    message: `${what}${message ? `: ${message}` : ` (HTTP ${response.status})`}${message && /[.!?]$/.test(message) ? "" : "."}`,
    remoteCode: code === undefined ? undefined : subcode === undefined ? String(code) : `${code}/${subcode}`,
  });
}

type Params = Record<string, string | undefined>;

function fill(target: URLSearchParams, params: Params): void {
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) target.set(key, value);
  }
}

export function graphGet(http: Http, url: string, params: Params, signal?: AbortSignal): Promise<Response> {
  const target = new URL(url);
  fill(target.searchParams, params);
  return send(http, target, { method: "GET", headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) });
}

/** POSTs a form. The access token travels in the body, not the URL. */
export function graphPost(http: Http, url: string, params: Params, signal?: AbortSignal): Promise<Response> {
  const body = new URLSearchParams();
  fill(body, params);
  return send(http, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    ...(signal ? { signal } : {}),
  });
}

/** The JSON object of a successful response. Some Instagram samples wrap it as { data: [ {...} ] }. */
export async function graphRecord(response: Response): Promise<Record<string, unknown>> {
  const json = await readJson(response);
  if (!isRecord(json)) return {};
  const first = Array.isArray(json.data) ? (json.data as unknown[])[0] : undefined;
  return isRecord(first) && json.id === undefined && json.access_token === undefined ? first : json;
}

/** An id from a Graph response: a string, or a number small enough to have survived JSON parsing. */
export function graphId(value: unknown): string | undefined {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : str(value);
  return id !== undefined && isGraphId(id) ? id : undefined;
}
