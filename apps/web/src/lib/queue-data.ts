import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { PostingSlot } from "./queue";

/** Every posting time in the workspace. RLS limits this to the caller's workspaces. */
export async function listSlots(workspaceId: string): Promise<PostingSlot[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("posting_slots")
    .select("id, connection_id, weekday, local_time")
    .eq("workspace_id", workspaceId)
    .order("weekday")
    .order("local_time");
  if (error) throw new Error(`Could not load posting times: ${error.message}`);
  return (data ?? []).map((s) => ({
    id: s.id as string,
    connectionId: s.connection_id as string,
    weekday: s.weekday as number,
    time: (s.local_time as string).slice(0, 5),
  }));
}

/** The time zone posting times are read in, or null when the creator hasn't set one yet (they then count as UTC). */
export async function getTimeZone(workspaceId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("workspaces").select("time_zone").eq("id", workspaceId).maybeSingle();
  if (error) throw new Error(`Could not load your time zone: ${error.message}`);
  return (data?.time_zone as string | null | undefined) ?? null;
}
