"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { revokeConnection } from "@/lib/connect/revoke";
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
  const revoked = await revokeConnection(admin, conn);

  const { error } = await admin.from("social_connections").delete().eq("id", conn.id);
  if (error) throw new Error(`Couldn't disconnect: ${error.message}`);
  refresh();
  return { revoked };
}
