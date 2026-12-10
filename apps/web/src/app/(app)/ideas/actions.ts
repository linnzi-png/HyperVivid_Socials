"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export interface IdeaState {
  error?: string;
  /** Changes on every successful save, so the form knows to clear itself. */
  savedAt?: number;
}

const ideaInput = z.object({
  title: z.string().trim().min(1, "Write the idea down first.").max(200, "Keep the idea under 200 characters. Put the detail in notes."),
  notes: z.string().trim().max(5000, "Keep the notes under 5,000 characters."),
  campaignId: z.uuid().nullable(),
});

export async function addIdea(_prev: IdeaState, form: FormData): Promise<IdeaState> {
  const parsed = ideaInput.safeParse({
    title: form.get("title") ?? "",
    notes: form.get("notes") ?? "",
    campaignId: String(form.get("campaignId") ?? "") || null,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("content_ideas").insert({
    workspace_id: workspace.id,
    title: parsed.data.title,
    notes: parsed.data.notes,
    campaign_id: parsed.data.campaignId,
  });
  if (error) return { error: "Couldn't save the idea. Try again." };
  refresh();
  return { savedAt: Date.now() };
}

type Failed = { error: string };

/** Drops an idea, or brings a dropped one back. Ideas that became posts are marked by the composer, not here. */
export async function setIdeaStatus(ideaId: string, status: "open" | "dropped"): Promise<Failed | void> {
  if (!z.uuid().safeParse(ideaId).success) return { error: "That idea was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("content_ideas").update({ status }).eq("workspace_id", workspace.id).eq("id", ideaId);
  if (error) return { error: "Couldn't update the idea. Try again." };
  refresh();
}

export async function setIdeaCampaign(ideaId: string, campaignId: string | null): Promise<Failed | void> {
  if (!z.uuid().safeParse(ideaId).success || (campaignId !== null && !z.uuid().safeParse(campaignId).success)) {
    return { error: "That idea was not found." };
  }
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase
    .from("content_ideas")
    .update({ campaign_id: campaignId })
    .eq("workspace_id", workspace.id)
    .eq("id", ideaId);
  if (error) return { error: "Couldn't move the idea. Try again." };
  refresh();
}

export async function deleteIdea(ideaId: string): Promise<Failed | void> {
  if (!z.uuid().safeParse(ideaId).success) return { error: "That idea was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("content_ideas").delete().eq("workspace_id", workspace.id).eq("id", ideaId);
  if (error) return { error: "Couldn't delete the idea. Try again." };
  refresh();
}
