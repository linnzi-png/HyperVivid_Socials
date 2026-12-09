import "server-only";
import { isSocialNetwork } from "@hypervivid/core";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { loadTokens } from "@/lib/publishing/store";
import type { AdminClient } from "@/lib/supabase/admin";

/**
 * Asks the network to revoke Amplivid's access for one connection. Best
 * effort: returns false when the network has no revoke call, the tokens are
 * gone, or the call fails. Callers delete the connection either way, which
 * removes the stored tokens.
 */
export async function revokeConnection(
  admin: AdminClient,
  conn: { id: string; network: string; scopes: string[] | null },
): Promise<boolean> {
  const adapter = isSocialNetwork(conn.network) ? getAdapter(conn.network) : null;
  if (!adapter?.revoke) return false;
  try {
    const tokens = await loadTokens(admin, await tokenKey(), conn.id, conn.scopes ?? []);
    if (!tokens) return false;
    await adapter.revoke(tokens);
    return true;
  } catch (error) {
    console.error(`Revoking ${conn.network} access failed`, error);
    return false;
  }
}
