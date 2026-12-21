"use server";

import { requireWorkspace } from "@/lib/auth";
import { withLink } from "@/lib/campaign-link";
import { AI_DAILY_LIMIT } from "@/lib/ai/captions";
import { aiWritingEnabled, writeIdeaPost } from "@/lib/ai/claude";
import { ideaPostRequest, type IdeaPost, type IdeaPostRequest } from "@/lib/ai/idea-post";
import { getCampaign, getIdea } from "@/lib/planner-data";
import { createClient } from "@/lib/supabase/server";
import { listTrendingTracks } from "@/lib/tiktok-music";
import { TRACK_PERIODS, type TikTokTrack, type TrackPeriod } from "@/lib/tiktok-sound";

export type IdeaPostResult = ({ ok: true } & IdeaPost) | { ok: false; error: string };

/** A video's scenes or a carousel's slides, with a caption and title, written by Claude from one of the workspace's ideas. */
export async function ideaToPost(raw: IdeaPostRequest): Promise<IdeaPostResult> {
  const { workspace } = await requireWorkspace();
  if (!aiWritingEnabled()) return { ok: false, error: "AI writing isn't switched on yet." };
  const parsed = ideaPostRequest.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "That request isn't valid." };

  // The idea is read here, by workspace, so nobody can have another workspace's idea written up.
  const idea = await getIdea(workspace.id, parsed.data.ideaId);
  if (!idea) return { ok: false, error: "That idea was not found." };
  const campaign = idea.campaignId ? await getCampaign(workspace.id, idea.campaignId) : null;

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
    return { ok: false, error: `You've used today's ${AI_DAILY_LIMIT} AI drafts. The count resets at midnight UTC. You can still start from the idea's own words.` };
  }

  try {
    const result = await writeIdeaPost({
      format: parsed.data.format,
      tone: parsed.data.tone,
      title: idea.title,
      notes: idea.notes,
      campaign: campaign ? { name: campaign.name, goal: campaign.goal, hasLink: Boolean(campaign.link) } : undefined,
    });
    // The campaign's link goes on by rule, not by asking the AI, so it is always there and always right.
    if (result.ok) return campaign?.link ? withLink(parsed.data.format, result, campaign.link) : result;
    return {
      ok: false,
      error:
        result.reason === "refused"
          ? "The AI couldn't work with that idea. Try rewording it, or start from the idea's own words."
          : "The AI didn't come back with a usable post. Try again, or start from the idea's own words.",
    };
  } catch (cause) {
    console.error("AI idea post request failed", cause);
    return { ok: false, error: "The AI is unavailable right now. Try again in a minute, or start from the idea's own words." };
  }
}

export type TrackListing = { ok: true; tracks: TikTokTrack[] } | { ok: false; error: string };

/** The tracks trending on TikTok that a video can carry, for a signed-in member of a workspace. */
export async function trendingTracks(period: TrackPeriod): Promise<TrackListing> {
  await requireWorkspace();
  if (!TRACK_PERIODS.includes(period)) return { ok: false, error: "That list isn't available." };
  const result = await listTrendingTracks(period);
  if (result.ok) {
    return result.tracks.length
      ? result
      : { ok: false, error: "TikTok sent back no tracks just now. Try again in a little while, or another time span." };
  }
  const messages = {
    not_set_up: "TikTok isn't set up on Amplivid yet, so its tracks can't be shown.",
    not_allowed: "TikTok hasn't given Amplivid access to its trending tracks yet. Videos can still be made without a sound.",
    busy: "TikTok is busy right now. Try again in a minute.",
    failed: "Couldn't get the tracks from TikTok. Try again in a minute.",
  } as const;
  return { ok: false, error: messages[result.reason] };
}
