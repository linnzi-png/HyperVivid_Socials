"use server";

import { requireWorkspace } from "@/lib/auth";
import { AI_DAILY_LIMIT, captionRequest, type CaptionRequest } from "@/lib/ai/captions";
import { aiWritingEnabled, writeCaptions } from "@/lib/ai/claude";
import { createClient } from "@/lib/supabase/server";

export type SuggestResult = { ok: true; options: string[] } | { ok: false; error: string };

/** Caption options from Claude for the signed-in creator's workspace, within the workspace's daily limit. */
export async function suggestCaptions(raw: CaptionRequest): Promise<SuggestResult> {
  const { workspace } = await requireWorkspace();
  if (!aiWritingEnabled()) return { ok: false, error: "AI writing isn't switched on yet." };
  const parsed = captionRequest.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That request isn't valid." };

  // Counted before the request goes out, so the daily limit holds even when requests arrive together.
  const supabase = await createClient();
  const { data: allowed, error } = await supabase.rpc("record_ai_request", {
    p_workspace_id: workspace.id,
    p_kind: "caption",
    p_daily_limit: AI_DAILY_LIMIT,
  });
  if (error) {
    console.error("Recording AI usage failed", error);
    return { ok: false, error: "Couldn't start AI writing. Try again." };
  }
  if (!allowed) {
    return { ok: false, error: `You've used today's ${AI_DAILY_LIMIT} AI drafts. The count resets at midnight UTC.` };
  }

  try {
    const result = await writeCaptions(parsed.data);
    if (result.ok) return result;
    return {
      ok: false,
      error:
        result.reason === "refused"
          ? "The AI couldn't write about that. Try describing the post differently."
          : "The AI didn't come back with a usable caption. Try again, or add a little more detail.",
    };
  } catch (cause) {
    console.error("AI caption request failed", cause);
    return { ok: false, error: "The AI writer is unavailable right now. Try again in a minute." };
  }
}
