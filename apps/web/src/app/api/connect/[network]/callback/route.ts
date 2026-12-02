import { type NextRequest, NextResponse } from "next/server";
import { isSocialNetwork } from "@hypervivid/core";
import { isPublisherError } from "@hypervivid/publishers";
import { getUser } from "@/lib/auth";
import { tokenKey } from "@/lib/crypto";
import { appUrl, connectCallbackUrl, getAdapter } from "@/lib/networks";
import { OAUTH_COOKIE, parse, stateMatches } from "@/lib/connect/oauth-state";
import { storeTokens } from "@/lib/publishing/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * The network sends the creator back here after they approve (or decline).
 * We check the state, swap the code for tokens, and save every account the
 * tokens can post to (a YouTube login can own several channels).
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/connect/[network]/callback">) {
  const { network } = await ctx.params;
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const back = (query: string) => {
    const response = NextResponse.redirect(new URL(`/accounts?${query}`, origin));
    response.cookies.delete({ name: OAUTH_COOKIE, path: "/api/connect" });
    return response;
  };

  const user = await getUser();
  if (!user) return NextResponse.redirect(new URL("/sign-in?next=/accounts", origin));
  if (!isSocialNetwork(network)) return back("error=unknown_network");
  const adapter = getAdapter(network);
  if (!adapter) return back(`error=not_ready&network=${network}`);

  const attempt = parse(request.cookies.get(OAUTH_COOKIE)?.value);
  if (!stateMatches(attempt, network, params.get("state"))) return back(`error=state&network=${network}`);
  const code = params.get("code");
  if (!code) return back(`error=declined&network=${network}`);

  // The creator's own workspace, read through RLS (never trusted from the request).
  const supabase = await createClient();
  const { data: membership } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", user.id)
    .order("role")
    .limit(1)
    .maybeSingle();
  if (!membership) return back("error=workspace");

  try {
    const tokens = await adapter.exchangeCode({
      code,
      redirectUri: connectCallbackUrl(appUrl(origin), network),
      codeVerifier: attempt!.verifier,
    });
    const accounts = await adapter.listAccounts({ tokens });
    if (accounts.length === 0) return back(`error=no_accounts&network=${network}`);

    const admin = createAdminClient();
    const key = await tokenKey();
    for (const account of accounts) {
      const { data: row, error } = await admin
        .from("social_connections")
        .upsert(
          {
            workspace_id: membership.workspace_id,
            network,
            account_kind: account.kind,
            remote_id: account.remoteId,
            display_name: account.displayName.slice(0, 200),
            handle: account.handle ?? null,
            avatar_url: account.avatarUrl?.startsWith("https://") ? account.avatarUrl : null,
            status: "active",
            scopes: [...tokens.scopes],
            connected_by: user.id,
          },
          { onConflict: "workspace_id,network,remote_id" },
        )
        .select("id")
        .single();
      if (error || !row) throw new Error(`Saving the connection failed: ${error?.message}`);
      await storeTokens(admin, key, row.id, tokens);
    }
    return back(`connected=${network}&count=${accounts.length}`);
  } catch (error) {
    console.error(`Connecting ${network} failed`, error);
    const code = isPublisherError(error) && error.code === "permission_missing" ? "permission" : "failed";
    return back(`error=${code}&network=${network}`);
  }
}
