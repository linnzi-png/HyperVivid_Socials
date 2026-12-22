import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Client } from "@/lib/clients";

/** The workspace's clients, by name. Row security limits this to the caller's workspaces. */
export async function listClients(workspaceId: string): Promise<Client[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("brands")
    .select("id, name")
    .eq("workspace_id", workspaceId)
    .is("archived_at", null)
    .order("name");
  if (error) throw new Error(`Could not load your clients: ${error.message}`);
  return (data ?? []).map((c) => ({ id: c.id as string, name: c.name as string }));
}
