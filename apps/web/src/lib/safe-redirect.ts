/** Only same-site paths, so a crafted ?next= cannot send people to another site. */
export function safeNext(value: string | null | undefined, fallback = "/home"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  return value;
}

/** Cookie that remembers where a Google sign-in should land. Set when the sign-in starts, read once by /auth/callback. */
export const NEXT_COOKIE = "amplivid_next";

/**
 * Where /auth/callback sends someone: the address's own `next` when it names a
 * page, otherwise the remembered one, otherwise Home.
 */
export function landingPath(queryNext: string | null | undefined, remembered: string | null | undefined): string {
  const fromQuery = safeNext(queryNext);
  return fromQuery !== "/home" ? fromQuery : safeNext(remembered);
}
