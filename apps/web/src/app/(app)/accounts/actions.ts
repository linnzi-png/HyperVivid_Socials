"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { isSocialNetwork } from "@hypervivid/core";
import { requireWorkspace } from "@/lib/auth";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { loadTokens } from "@/lib/publishing/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * Disconnects an account: revokes Amplivid's access at the network (best
 * effort), then deletes the connection and its tokens. Posts already
 * published stay in the creator's history; scheduled ones will fail with
 * "account disconnected".
 */
export async function disconnectAccount(connectionId: string): Promise<{ revoked: boolean }> {
  if (!z.uuid().safeParse(connectionId).success) return { revoked: false };
  await requireWorkspace();

  // Read through RLS first: proves the caller belongs to this connection's workspace.
  const supabase = await createClient();
  const { data: conn } = await supabase.from("social_connections").select("id, network, scopes").eq("id", connectionId).maybeSingle();
  if (!conn) return { revoked: false };

  const admin = createAdminClient();
  let revoked = false;
  const adapter = isSocialNetwork(conn.network) ? getAdapter(conn.network) : null;
  try {
    const tokens = await loadTokens(admin, await tokenKey(), conn.id, conn.scopes ?? []);
    if (adapter?.revoke && tokens) {
      await adapter.revoke(tokens);
      revoked = true;
    }
  } catch (error) {
    console.error(`Revoking ${conn.network} access failed; deleting the connection anyway`, error);
  }

  const { error } = await admin.from("social_connections").delete().eq("id", conn.id);
  if (error) throw new Error(`Couldn't disconnect: ${error.message}`);
  refresh();
  return { revoked };
}
