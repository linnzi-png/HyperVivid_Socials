"use server";

import { refresh } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { syncStats } from "@/lib/stats-data";

export type RefreshResult = { ok: true; updated: number; failed: number; waiting: number } | { ok: false; error: string };

/** Reads fresh numbers from the networks for the caller's own workspace. */
export async function refreshStats(): Promise<RefreshResult> {
  // The workspace comes from the signed-in user's membership, never from the request.
  const { workspace } = await requireWorkspace();
  try {
    const summary = await syncStats(workspace.id);
    refresh();
    return { ok: true, ...summary };
  } catch (error) {
    console.error("Refreshing stats failed", error);
    return { ok: false, error: "Couldn't update the numbers. Try again in a few minutes." };
  }
}
