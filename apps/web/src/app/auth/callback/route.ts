import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { landingPath, NEXT_COOKIE } from "@/lib/safe-redirect";

/** Lands email confirmations and Google sign-ins: swaps the one-time code for a session. */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const next = landingPath(searchParams.get("next"), request.cookies.get(NEXT_COOKIE)?.value);
  let response = NextResponse.redirect(new URL("/sign-in?error=link", origin));
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) response = NextResponse.redirect(new URL(next, origin));
  }
  // Used once: the next sign-in starts clean.
  response.cookies.delete({ name: NEXT_COOKIE, path: "/auth/callback" });
  return response;
}
