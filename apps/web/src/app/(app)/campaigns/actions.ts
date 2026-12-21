"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { campaignLink } from "@/lib/campaign-link";
import { createClient } from "@/lib/supabase/server";

export interface CampaignState {
  error?: string;
  message?: string;
}

const day = z.iso.date("Pick a date.");

const campaignInput = z
  .object({
    name: z.string().trim().min(1, "Give the campaign a name.").max(80, "Use 80 characters or fewer for the name."),
    goal: z.string().trim().max(500, "Keep the goal under 500 characters."),
    startsOn: day,
    endsOn: day,
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(),
    // Empty means no link. Anything else has to tidy up into a full https address.
    link: z
      .string()
      .trim()
      .transform((typed, ctx) => {
        if (!typed) return null;
        const link = campaignLink(typed);
        if (!link) ctx.addIssue({ code: "custom", message: "That link isn't a web address. Use one like resumereadyhq.com." });
        return link;
      }),
  })
  .refine((c) => c.endsOn >= c.startsOn, { message: "The end date can't be before the start date." });

function read(form: FormData) {
  const color = String(form.get("color") ?? "");
  return campaignInput.safeParse({
    name: form.get("name") ?? "",
    goal: form.get("goal") ?? "",
    startsOn: form.get("startsOn") ?? "",
    endsOn: form.get("endsOn") ?? "",
    color: color || null,
    link: form.get("link") ?? "",
  });
}

export async function createCampaign(_prev: CampaignState, form: FormData): Promise<CampaignState> {
  const parsed = read(form);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("campaigns")
    .insert({
      workspace_id: workspace.id,
      name: parsed.data.name,
      goal: parsed.data.goal,
      starts_on: parsed.data.startsOn,
      ends_on: parsed.data.endsOn,
      color: parsed.data.color,
      link: parsed.data.link,
    })
    .select("id")
    .single();
  if (error || !data) return { error: "Couldn't save the campaign. Try again." };
  redirect(`/campaigns/${data.id}`);
}

export async function updateCampaign(campaignId: string, _prev: CampaignState, form: FormData): Promise<CampaignState> {
  if (!z.uuid().safeParse(campaignId).success) return { error: "That campaign was not found." };
  const parsed = read(form);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("campaigns")
    .update({
      name: parsed.data.name,
      goal: parsed.data.goal,
      starts_on: parsed.data.startsOn,
      ends_on: parsed.data.endsOn,
      color: parsed.data.color,
      link: parsed.data.link,
    })
    .eq("workspace_id", workspace.id)
    .eq("id", campaignId)
    .select("id");
  if (error) return { error: "Couldn't save the campaign. Try again." };
  if (!data?.length) return { error: "That campaign was not found." };
  refresh();
  return { message: "Saved." };
}

/** Archiving hides a campaign from the calendar and pickers. Its posts and ideas keep their link to it. */
export async function archiveCampaign(campaignId: string, archived: boolean): Promise<{ error: string } | void> {
  if (!z.uuid().safeParse(campaignId).success) return { error: "That campaign was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase
    .from("campaigns")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", workspace.id)
    .eq("id", campaignId);
  if (error) return { error: "Couldn't update the campaign. Try again." };
  refresh();
}

/** Deletes the campaign only. Its posts and ideas stay, without a campaign. */
export async function deleteCampaign(campaignId: string): Promise<{ error: string } | void> {
  if (!z.uuid().safeParse(campaignId).success) return { error: "That campaign was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("campaigns").delete().eq("workspace_id", workspace.id).eq("id", campaignId);
  if (error) return { error: "Couldn't delete the campaign. Try again." };
  redirect("/campaigns");
}
