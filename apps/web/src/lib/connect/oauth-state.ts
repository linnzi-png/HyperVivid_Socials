/**
 * The OAuth "state" and PKCE verifier for one connect attempt, kept in a
 * short-lived httpOnly cookie between the redirect to the network and the
 * callback. The callback must see the same state the network echoes back.
 */
export const OAUTH_COOKIE = "amplivid_oauth";
export const OAUTH_COOKIE_MAX_AGE = 10 * 60;

export interface OAuthAttempt {
  network: string;
  state: string;
  verifier: string;
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** RFC 7636 S256 challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function newAttempt(network: string): OAuthAttempt {
  return { network, state: randomToken(), verifier: randomToken(48) };
}

export function serialize(attempt: OAuthAttempt): string {
  return Buffer.from(JSON.stringify(attempt)).toString("base64url");
}

export function parse(value: string | undefined): OAuthAttempt | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<OAuthAttempt>;
    if (typeof parsed.network !== "string" || typeof parsed.state !== "string" || typeof parsed.verifier !== "string") {
      return null;
    }
    return { network: parsed.network, state: parsed.state, verifier: parsed.verifier };
  } catch {
    return null;
  }
}

/** Constant-time comparison of the state the network returned with ours. */
export function stateMatches(attempt: OAuthAttempt | null, network: string, returned: string | null): boolean {
  if (!attempt || !returned || attempt.network !== network) return false;
  const a = Buffer.from(attempt.state);
  const b = Buffer.from(returned);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
