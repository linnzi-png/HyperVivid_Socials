"use server";

import { requireWorkspace } from "@/lib/auth";
import { AI_DAILY_LIMIT } from "@/lib/ai/captions";
import { carouselRequest, type CarouselRequest } from "@/lib/ai/carousel";
import { aiWritingEnabled, writeCarousel } from "@/lib/ai/claude";
import type { Slide } from "@/lib/carousel";
import { createClient } from "@/lib/supabase/server";

export type CarouselSlidesResult = { ok: true; slides: Slide[]; caption: string } | { ok: false; error: string };

/** Carousel slides and a caption from Claude, written from the creator's script, within the workspace's daily AI limit. */
export async function scriptToSlides(raw: CarouselRequest): Promise<CarouselSlidesResult> {
  const { workspace } = await requireWorkspace();
  if (!aiWritingEnabled()) return { ok: false, error: "AI writing isn't switched on yet." };
  const parsed = carouselRequest.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That request isn't valid." };

  // Counted with caption drafts: one shared daily allowance of AI requests per workspace.
  const supabase = await createClient();
  const { data: allowed, error } = await supabase.rpc("record_ai_request", {
    p_workspace_id: workspace.id,
    p_kind: "caption",
    p_daily_limit: AI_DAILY_LIMIT,
  });
  if (error) {
    console.error("Recording AI usage failed", error);
    return { ok: false, error: "Couldn't start the AI. Try again." };
  }
  if (!allowed) {
    return { ok: false, error: `You've used today's ${AI_DAILY_LIMIT} AI drafts. The count resets at midnight UTC. You can still split the script yourself.` };
  }

  try {
    const result = await writeCarousel(parsed.data);
    if (result.ok) return result;
    return {
      ok: false,
      error:
        result.reason === "refused"
          ? "The AI couldn't work with that script. Try rewording it, or split it yourself."
          : "The AI didn't come back with usable slides. Try again, or split the script yourself.",
    };
  } catch (cause) {
    console.error("AI carousel request failed", cause);
    return { ok: false, error: "The AI is unavailable right now. Try again in a minute, or split the script yourself." };
  }
}
