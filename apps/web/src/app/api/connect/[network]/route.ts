import { type NextRequest, NextResponse } from "next/server";
import { isSocialNetwork } from "@hypervivid/core";
import { getUser } from "@/lib/auth";
import { appUrl, connectCallbackUrl, getAdapter } from "@/lib/networks";
import { newAttempt, OAUTH_COOKIE, OAUTH_COOKIE_MAX_AGE, pkceChallenge, serialize } from "@/lib/connect/oauth-state";

/** Starts connecting an account: sends the creator to the network's own login and consent screen. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/connect/[network]">) {
  const { network } = await ctx.params;
  const origin = request.nextUrl.origin;
  if (!(await getUser())) return NextResponse.redirect(new URL(`/sign-in?next=/accounts`, origin));
  if (!isSocialNetwork(network)) return NextResponse.redirect(new URL("/accounts?error=unknown_network", origin));
  const adapter = getAdapter(network);
  if (!adapter) return NextResponse.redirect(new URL(`/accounts?error=not_ready&network=${network}`, origin));

  const attempt = newAttempt(network);
  const url = adapter.getAuthorizationUrl({
    redirectUri: connectCallbackUrl(appUrl(origin), network),
    state: attempt.state,
    codeChallenge: await pkceChallenge(attempt.verifier),
  });

  const response = NextResponse.redirect(url);
  response.cookies.set(OAUTH_COOKIE, serialize(attempt), {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/api/connect",
    maxAge: OAUTH_COOKIE_MAX_AGE,
  });
  return response;
}
