"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/** Sets how many posts a week the creator is aiming for. Only the workspace owner can change it. */
export async function setWeeklyGoal(goal: number): Promise<{ error: string } | void> {
  const parsed = z.number().int().min(1).max(50).safeParse(goal);
  if (!parsed.success) return { error: "Pick a goal between 1 and 50 posts a week." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase.from("workspaces").update({ weekly_post_goal: parsed.data }).eq("id", workspace.id).select("id");
  if (error || !data?.length) return { error: "Couldn't save your goal. Try again." };
  refresh();
}
