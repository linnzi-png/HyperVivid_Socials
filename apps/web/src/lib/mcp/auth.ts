import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseEnv } from "../supabase/env";

export interface McpSession {
  /** Acts as the signed-in person: every read and write goes through row security. */
  supabase: SupabaseClient;
  userId: string;
  workspace: { id: string; name: string; timeZone: string | null };
}

/** The token from an `Authorization: Bearer ...` header, or null. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)$/i.exec((header ?? "").trim());
  return match ? match[1]! : null;
}

/**
 * Who is calling the connector. The token is the one Supabase Auth gave the
 * AI app after the person approved it on /oauth/consent. Supabase checks it
 * (signature and expiry), and the database then treats the caller as that
 * person, so the connector can never reach another workspace.
 */
export async function authenticate(header: string | null): Promise<McpSession | null> {
  const token = bearerToken(header);
  if (!token) return null;
  const { url, publishableKey } = supabaseEnv();
  const supabase = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  let claims: Record<string, unknown> | undefined;
  try {
    const { data, error } = await supabase.auth.getClaims(token);
    if (error) return null;
    claims = data?.claims;
  } catch {
    // Something that only looks like a token cannot even be read. That is a bad token, not a server fault.
    return null;
  }
  if (typeof claims?.sub !== "string" || claims.role !== "authenticated" || claims.is_anonymous === true) return null;
  const userId = claims.sub;

  // The signature check above passes for as long as the token has not expired,
  // which is up to an hour after the person removed the app in Settings. Asking
  // Supabase for the user fails as soon as the app's access is removed, so a
  // removed app is turned away on its very next request.
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || data.user?.id !== userId) return null;
  } catch {
    return null;
  }

  const { data: member, error: memberError } = await supabase
    .from("workspace_members")
    .select("role, workspaces (id, name, time_zone)")
    .eq("user_id", userId)
    .order("role", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (memberError) throw new Error(`Could not load the workspace: ${memberError.message}`);
  const ws = member?.workspaces as unknown as { id: string; name: string; time_zone: string | null } | null | undefined;
  if (!ws) return null;
  return { supabase, userId, workspace: { id: ws.id, name: ws.name, timeZone: ws.time_zone } };
}
