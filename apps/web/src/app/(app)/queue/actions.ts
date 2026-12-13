"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { queueError } from "@/lib/queue";
import { listSlots } from "@/lib/queue-data";
import { createClient } from "@/lib/supabase/server";

export type QueueResult = { ok: true } | { ok: false; error: string };

const zoneInput = z.string().min(1).max(64);

const slotsInput = z.object({
  connectionId: z.uuid(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day.").max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time."),
  /** The browser's time zone. It becomes the workspace's only when none is set yet. */
  timeZone: zoneInput.optional(),
});

/**
 * The accounts that have posting times right now. The composer asks again
 * each time it comes back on screen, because the copy of the page the browser
 * kept may be older than the times the creator just added on the Queue page.
 */
export async function queueAccountIds(): Promise<string[]> {
  const { workspace } = await requireWorkspace();
  const slots = await listSlots(workspace.id);
  return [...new Set(slots.map((s) => s.connectionId))];
}

/** Adds one posting time on each picked day. A day that already has that time is left as it is. */
export async function addPostingTimes(raw: z.input<typeof slotsInput>): Promise<QueueResult> {
  const parsed = slotsInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That posting time isn't valid." };
  const { connectionId, time, timeZone } = parsed.data;
  const weekdays = [...new Set(parsed.data.weekdays)];
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();

  // Read through RLS: only an account in the caller's own workspace comes back.
  const { data: conn, error: connError } = await supabase
    .from("social_connections")
    .select("id")
    .eq("workspace_id", workspace.id)
    .eq("id", connectionId)
    .maybeSingle();
  if (connError) return { ok: false, error: queueError(connError) };
  if (!conn) return { ok: false, error: "That account is no longer connected." };

  // The first posting time fixes the time zone they are all read in. Only the
  // owner may set it, so for anyone else this changes nothing and times stay
  // in the zone the page showed them.
  if (timeZone) {
    const { error: zoneError } = await supabase
      .from("workspaces")
      .update({ time_zone: timeZone })
      .eq("id", workspace.id)
      .is("time_zone", null);
    // Stop here: saving times while the zone is unset would read them as UTC,
    // not as the zone the page is showing.
    if (zoneError) {
      console.error("Setting the workspace time zone failed", zoneError);
      return { ok: false, error: queueError(zoneError) };
    }
  }

  // An editor's update above changes no row and reports no error, so check
  // the zone really is set: times saved without one would be read as UTC
  // while the page shows them in the browser's zone.
  const { data: ws, error: wsError } = await supabase
    .from("workspaces")
    .select("time_zone")
    .eq("id", workspace.id)
    .maybeSingle();
  if (wsError) return { ok: false, error: queueError(wsError) };
  if (!ws?.time_zone) {
    return { ok: false, error: "The workspace owner needs to set the time zone on this page before posting times can be added." };
  }

  const { error } = await supabase.from("posting_slots").upsert(
    weekdays.map((weekday) => ({ connection_id: connectionId, weekday, local_time: time })),
    { onConflict: "connection_id,weekday,local_time", ignoreDuplicates: true },
  );
  if (error) return { ok: false, error: queueError(error) };
  refresh();
  return { ok: true };
}

export async function removePostingTime(slotId: string): Promise<QueueResult> {
  if (!z.uuid().safeParse(slotId).success) return { ok: false, error: "That posting time was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("posting_slots").delete().eq("workspace_id", workspace.id).eq("id", slotId);
  if (error) return { ok: false, error: queueError(error) };
  refresh();
  return { ok: true };
}

/** Changes the time zone posting times are read in. Posts already in the queue keep the time they were given. */
export async function setTimeZone(timeZone: string): Promise<QueueResult> {
  const parsed = zoneInput.safeParse(timeZone);
  if (!parsed.success) return { ok: false, error: queueError({ message: "unknown_time_zone" }) };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase.from("workspaces").update({ time_zone: parsed.data }).eq("id", workspace.id).select("id");
  if (error) return { ok: false, error: queueError(error) };
  if (!data?.length) return { ok: false, error: "Only the workspace owner can change the time zone." };
  refresh();
  return { ok: true };
}
