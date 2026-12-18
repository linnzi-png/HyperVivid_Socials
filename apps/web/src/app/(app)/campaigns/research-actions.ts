"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { AI_DAILY_LIMIT } from "@/lib/ai/captions";
import { requireWorkspace } from "@/lib/auth";
import { getCampaign } from "@/lib/planner-data";
import { TOPIC_MAX, TOPIC_MIN } from "@/lib/research";
import { loadResearch, runResearch } from "@/lib/research-data";
import { createClient } from "@/lib/supabase/server";

export interface ResearchFormState {
  error?: string;
  message?: string;
}

const topicInput = z
  .string()
  .trim()
  .min(TOPIC_MIN, "Say what the campaign is about, in a few words.")
  .max(TOPIC_MAX, `Keep it under ${TOPIC_MAX} characters.`);

/** Looks up other creators' most viewed recent posts on the campaign's subject. */
export async function researchCompetitors(campaignId: string, _prev: ResearchFormState, form: FormData): Promise<ResearchFormState> {
  if (!z.uuid().safeParse(campaignId).success) return { error: "That campaign was not found." };
  const topic = topicInput.safeParse(form.get("topic") ?? "");
  if (!topic.success) return { error: topic.error.issues[0]?.message };
  // The workspace comes from the signed-in user's membership, and the campaign is read through it.
  const { workspace } = await requireWorkspace();
  const campaign = await getCampaign(workspace.id, campaignId);
  if (!campaign) return { error: "That campaign was not found." };

  const supabase = await createClient();
  // Counted with caption drafts: one shared daily allowance of AI requests per workspace.
  const allowAi = async () => {
    const { data, error } = await supabase.rpc("record_ai_request", { p_workspace_id: workspace.id, p_kind: "caption", p_daily_limit: AI_DAILY_LIMIT });
    if (error) console.error("Recording AI usage failed", error);
    return !error && Boolean(data);
  };

  try {
    const result = await runResearch(workspace.id, { id: campaign.id, name: campaign.name, goal: campaign.goal }, topic.data, allowAi);
    refresh();
    if (!result.ok) return { error: result.error };
    return {
      message:
        result.found === 0
          ? "No recent videos matched. Try describing the campaign in different words."
          : `Found ${result.found} recent ${result.found === 1 ? "video" : "videos"}.`,
    };
  } catch (error) {
    console.error("Competitor research failed", error);
    return { error: "Couldn't look up competitors just now. Try again in a few minutes." };
  }
}

/** Saves one of the AI's post ideas into the campaign's ideas. */
export async function saveResearchIdea(campaignId: string, index: number): Promise<{ error: string } | { saved: true }> {
  if (!z.uuid().safeParse(campaignId).success || !Number.isInteger(index) || index < 0) return { error: "That idea was not found." };
  const { workspace } = await requireWorkspace();
  const { state } = await loadResearch(workspace.id, campaignId);
  const idea = state?.insights?.ideas[index];
  if (!idea) return { error: "That idea was not found. Reload the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.from("content_ideas").insert({
    workspace_id: workspace.id,
    campaign_id: campaignId,
    title: idea.title.slice(0, 200),
    notes: idea.notes,
  });
  if (error) return { error: "Couldn't save the idea. Try again." };
  refresh();
  return { saved: true };
}
