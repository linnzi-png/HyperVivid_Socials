"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { cleanClientName, postsSplitByMove } from "@/lib/clients";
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

export type ClientResult = { ok: true } | { ok: false; error: string };

const NAME_ERROR = "Give the client a name of up to 80 characters.";
const NAME_TAKEN = "You already have a client with that name.";

/** Adds a client: a named group that keeps one customer's accounts apart from the others. */
export async function addClient(rawName: string): Promise<ClientResult> {
  const name = cleanClientName(String(rawName ?? ""));
  if (!name) return { ok: false, error: NAME_ERROR };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("brands").insert({ workspace_id: workspace.id, name });
  if (error) return { ok: false, error: error.code === "23505" ? NAME_TAKEN : "Couldn't add the client. Try again." };
  refresh();
  return { ok: true };
}

export async function renameClient(clientId: string, rawName: string): Promise<ClientResult> {
  const name = cleanClientName(String(rawName ?? ""));
  if (!z.uuid().safeParse(clientId).success) return { ok: false, error: "That client no longer exists." };
  if (!name) return { ok: false, error: NAME_ERROR };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase.from("brands").update({ name }).eq("workspace_id", workspace.id).eq("id", clientId).select("id");
  if (error) return { ok: false, error: error.code === "23505" ? NAME_TAKEN : "Couldn't rename the client. Try again." };
  if (!data?.length) return { ok: false, error: "That client no longer exists." };
  refresh();
  return { ok: true };
}

/** Removes a client. Its accounts stay connected and go back to no client. */
export async function removeClient(clientId: string): Promise<ClientResult> {
  if (!z.uuid().safeParse(clientId).success) return { ok: false, error: "That client no longer exists." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase.from("brands").delete().eq("workspace_id", workspace.id).eq("id", clientId).select("id");
  if (error) return { ok: false, error: "Couldn't remove the client. Try again." };
  // Row security lets only the workspace owner delete, and says nothing when it refuses.
  if (!data?.length) return { ok: false, error: "Only the workspace owner can remove a client." };
  refresh();
  return { ok: true };
}

/** Puts a connected account under a client, or under none. */
export async function setAccountClient(connectionId: string, clientId: string | null): Promise<ClientResult> {
  const ids = z.object({ connectionId: z.uuid(), clientId: z.uuid().nullable() }).safeParse({ connectionId, clientId });
  if (!ids.success) return { ok: false, error: "That account or client no longer exists." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();

  // Drafts and scheduled posts that go to this account together with others must not end up spanning two clients.
  const { data: waiting, error: waitingError } = await supabase
    .from("post_targets")
    .select("post_id")
    .eq("connection_id", ids.data.connectionId)
    .in("status", ["draft", "scheduled"]);
  if (waitingError) return { ok: false, error: "Couldn't check this account's posts. Try again." };
  const postIds = [...new Set((waiting ?? []).map((t) => t.post_id as string))];
  if (postIds.length) {
    const { data: others, error: othersError } = await supabase
      .from("post_targets")
      .select("post_id, social_connections!inner(brand_id)")
      .in("post_id", postIds)
      .neq("connection_id", ids.data.connectionId);
    if (othersError) return { ok: false, error: "Couldn't check this account's posts. Try again." };
    const split = postsSplitByMove(
      (others ?? []).map((t) => {
        const conn = t.social_connections as unknown as { brand_id: string | null } | { brand_id: string | null }[];
        return { postId: t.post_id as string, clientId: (Array.isArray(conn) ? conn[0]?.brand_id : conn.brand_id) ?? null };
      }),
      ids.data.clientId,
    );
    if (split > 0) {
      return {
        ok: false,
        error: `This account shares ${split === 1 ? "a draft or scheduled post" : `${split} drafts or scheduled posts`} with accounts that would then belong to a different client. Change or delete ${split === 1 ? "that post" : "those posts"} first, or move the other accounts too.`,
      };
    }
  }

  const { data, error } = await supabase
    .from("social_connections")
    .update({ brand_id: ids.data.clientId })
    .eq("workspace_id", workspace.id)
    .eq("id", ids.data.connectionId)
    .select("id");
  // The database refuses a client from another workspace or one that was just removed.
  if (error) return { ok: false, error: error.code === "23514" || error.code === "23503" ? "That client no longer exists." : "Couldn't move the account. Try again." };
  if (!data?.length) return { ok: false, error: "That account is no longer connected." };
  refresh();
  return { ok: true };
}
