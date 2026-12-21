"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { TONES } from "@/lib/ai/captions";
import { requireWorkspace } from "@/lib/auth";
import { fetchFeed } from "@/lib/feed-fetch";
import { checkFeedUrl, FEED_RECHECK_SECONDS, MAX_FEEDS } from "@/lib/feeds";
import { checkFeed, claimFeed, rememberItems } from "@/lib/feeds-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const feedInput = z.object({
  url: z.string().trim().min(1, "Enter your feed's address.").max(500),
  mode: z.enum(["draft", "queue"]),
  tone: z.enum(TONES),
  connectionIds: z.array(z.uuid()).min(1, "Pick at least one account.").max(20),
  campaignId: z.uuid().nullable(),
});
export type FeedInput = z.infer<typeof feedInput>;
export type FeedResult = { ok: true; message?: string } | { ok: false; error: string };

function saveError(error: { code?: string; message?: string }): string {
  const message = error.message ?? "";
  if (message.includes("too_many_feeds")) return `You can follow up to ${MAX_FEEDS} feeds. Remove one first.`;
  if (message.includes("not connected to this workspace")) return "One of those accounts is no longer connected.";
  if (error.code === "23505") return "You already follow that feed.";
  if (error.code === "23503") return "That campaign no longer exists. Pick another one, or none.";
  return "Couldn't save that. Try again.";
}

/** Starts following a feed. What is in it today is remembered and never posted; only later entries become posts. */
export async function addFeed(raw: FeedInput): Promise<FeedResult> {
  const { workspace } = await requireWorkspace();
  const parsed = feedInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That isn't valid." };
  const input = parsed.data;
  const address = checkFeedUrl(input.url);
  if (!address.ok) return address;

  const fetched = await fetchFeed(address.url);
  if (!fetched.ok) return fetched;

  // Saved through RLS as the signed-in member, so the database decides whether they may.
  const supabase = await createClient();
  const { data: feed, error } = await supabase
    .from("content_feeds")
    .insert({
      workspace_id: workspace.id,
      url: address.url,
      title: fetched.feed.title || null,
      mode: input.mode,
      tone: input.tone,
      connection_ids: [...new Set(input.connectionIds)],
      campaign_id: input.campaignId,
    })
    .select("id, workspace_id")
    .single();
  if (error || !feed) return { ok: false, error: saveError(error ?? {}) };

  try {
    await rememberItems({ id: feed.id as string, workspace_id: feed.workspace_id as string }, fetched.feed.items);
  } catch (cause) {
    // Without the starting point every old entry would look new, so the feed is not kept.
    console.error("Remembering a new feed's entries failed", cause);
    await supabase.from("content_feeds").delete().eq("id", feed.id);
    return { ok: false, error: "Couldn't finish adding that feed. Try again." };
  }
  refresh();
  const count = fetched.feed.items.length;
  return { ok: true, message: `Following ${fetched.feed.title || "your feed"}. The ${count} ${count === 1 ? "entry" : "entries"} already there won't be posted; new ones will.` };
}

export async function removeFeed(feedId: string): Promise<FeedResult> {
  const { workspace } = await requireWorkspace();
  if (!z.uuid().safeParse(feedId).success) return { ok: false, error: "That feed was not found." };
  const supabase = await createClient();
  const { error } = await supabase.from("content_feeds").delete().eq("workspace_id", workspace.id).eq("id", feedId);
  if (error) return { ok: false, error: "Couldn't remove that feed. Try again." };
  refresh();
  return { ok: true };
}

export async function setFeedEnabled(feedId: string, enabled: boolean): Promise<FeedResult> {
  const { workspace } = await requireWorkspace();
  if (!z.uuid().safeParse(feedId).success) return { ok: false, error: "That feed was not found." };
  const supabase = await createClient();
  const { error } = await supabase.from("content_feeds").update({ enabled }).eq("workspace_id", workspace.id).eq("id", feedId);
  if (error) return { ok: false, error: "Couldn't change that feed. Try again." };
  refresh();
  return { ok: true };
}

/** Checks one feed right now instead of waiting for the hourly check. */
export async function checkFeedNow(feedId: string): Promise<FeedResult> {
  const { workspace } = await requireWorkspace();
  if (!z.uuid().safeParse(feedId).success) return { ok: false, error: "That feed was not found." };
  // Read through RLS first: only a member of the feed's workspace gets past this line.
  const supabase = await createClient();
  const { data: mine, error } = await supabase
    .from("content_feeds")
    .select("id, enabled")
    .eq("workspace_id", workspace.id)
    .eq("id", feedId)
    .maybeSingle();
  if (error) return { ok: false, error: "Couldn't load that feed. Try again." };
  if (!mine) return { ok: false, error: "That feed was not found." };
  if (!mine.enabled) return { ok: false, error: "This feed is paused. Switch it on first." };

  try {
    const admin = createAdminClient();
    const feed = await claimFeed(admin, feedId, FEED_RECHECK_SECONDS);
    if (!feed) return { ok: false, error: "This feed was checked a moment ago. Try again in a couple of minutes." };
    const result = await checkFeed(admin, feed);
    refresh();
    if (result.error) return { ok: false, error: result.error };
    if (result.drafted === 0 && result.failed === 0) {
      return { ok: true, message: result.waiting ? "New entries are waiting: today's limit for this feed is used." : "Nothing new in the feed." };
    }
    const made = `${result.drafted} new ${result.drafted === 1 ? "entry" : "entries"} turned into posts.`;
    return { ok: true, message: result.failed ? `${made} ${result.failed} couldn't be turned into posts.` : made };
  } catch (cause) {
    console.error("Checking a feed on request failed", cause);
    return { ok: false, error: "Couldn't check the feed. Try again." };
  }
}
