import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { isSocialNetwork } from "@hypervivid/core";
import { CAPABILITIES, type MediaAsset, formatNotBuilt, validatePost } from "@hypervivid/publishers";
import { MIXED_CLIENTS, mixesClients } from "@/lib/clients";
import { queueError } from "@/lib/queue";
import { tiktokSoundSchema } from "@/lib/tiktok-sound";
import { formatForNetwork, inferFormat } from "@/lib/publishing/format";
import { runWorker } from "@/lib/publishing/run";

/**
 * Checking and saving a new post. Shared by the composer's server action and
 * the connector for AI assistants (/api/mcp), so both follow the same rules.
 * The Supabase client passed in must act as the person (row security applies).
 */

const mediaInput = z.object({
  path: z.string().min(3).max(500),
  kind: z.enum(["image", "video"]),
  mimeType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSeconds: z.number().positive().optional(),
});

export const postInput = z.object({
  caption: z.string().max(70000),
  title: z.string().trim().max(300).optional(),
  visibility: z.enum(["public", "private"]),
  connectionIds: z.array(z.uuid()).max(20),
  media: z.array(mediaInput).max(20),
  /** The campaign the post belongs to, or null for none. */
  campaignId: z.uuid().nullable().optional(),
  /** The saved idea this post was written from. It is marked as used once the post is saved. */
  ideaId: z.uuid().optional(),
  /** A TikTok track to add to the video on TikTok. Set when the post is created; an edit leaves it as it is. */
  tiktokSound: tiktokSoundSchema.optional(),
  when: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("draft") }),
    z.object({ mode: z.literal("now") }),
    /** The next open posting time of the picked accounts. The database picks it. */
    z.object({ mode: z.literal("queue") }),
    z.object({ mode: z.literal("schedule"), at: z.iso.datetime({ offset: true }) }),
  ]),
});

export type PostInput = z.infer<typeof postInput>;
export const CAMPAIGN_GONE = "That campaign no longer exists. Pick another one, or none.";

export type PostResult = { ok: true; postId: string } | { ok: false; error: string; issues?: string[] };

export function runWorkerSoon() {
  after(async () => {
    try {
      await runWorker();
    } catch (error) {
      console.error("Publish worker run after scheduling failed", error);
    }
  });
}

type Supabase = SupabaseClient;
export type Checked = { ok: true; input: z.infer<typeof postInput>; format: ReturnType<typeof inferFormat>; publishAt: Date | null };

/** Everything that must hold before a post is saved or changed: shape, time, files, accounts and each network's limits. */
export async function checkPost(raw: PostInput, workspaceId: string, supabase: Supabase): Promise<Checked | (PostResult & { ok: false })> {
  const parsed = postInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That post isn't valid." };
  const input = parsed.data;

  if (input.when.mode !== "draft" && input.connectionIds.length === 0) {
    return { ok: false, error: "Pick at least one account to post to." };
  }
  if (input.media.some((m) => !m.path.startsWith(`${workspaceId}/`))) {
    return { ok: false, error: "One of the files isn't in your workspace. Upload it again." };
  }
  const publishAt =
    input.when.mode === "schedule" ? new Date(input.when.at) : input.when.mode === "now" ? new Date() : null;
  if (input.when.mode === "schedule" && publishAt!.getTime() < Date.now() - 60_000) {
    return { ok: false, error: "That time has already passed. Pick a time in the future, or post now." };
  }

  // Accounts, read through RLS: only this workspace's connections come back.
  const { data: connections, error: connError } = await supabase
    .from("social_connections")
    .select("id, network, account_kind, remote_id, display_name, status, brand_id")
    .eq("workspace_id", workspaceId)
    .in("id", input.connectionIds.length ? input.connectionIds : ["00000000-0000-0000-0000-000000000000"]);
  if (connError) return { ok: false, error: "Couldn't load your accounts. Try again." };
  if ((connections ?? []).length !== new Set(input.connectionIds).size) {
    return { ok: false, error: "One of those accounts is no longer connected." };
  }
  // An agency's clients stay apart: one post never goes to two clients' accounts. Drafts too, so none is left to slip out later.
  if (mixesClients((connections ?? []).map((c) => ({ clientId: (c.brand_id as string | null) ?? null })))) {
    return { ok: false, error: MIXED_CLIENTS };
  }
  if (input.when.mode === "queue") {
    // Checked before anything is saved, so the usual reason a queue add fails never leaves a stray draft behind.
    const { count, error: slotError } = await supabase
      .from("posting_slots")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .in("connection_id", input.connectionIds);
    if (slotError) return { ok: false, error: "Couldn't load your posting times. Try again." };
    if (!count) return { ok: false, error: queueError({ message: "no_posting_times" }) };
  }

  // Check the post against every picked network before saving anything.
  const format = inferFormat(input.media);
  const media: MediaAsset[] = input.media.map((m, i) => ({ ...m, id: String(i), url: "about:blank" }));
  const issues: string[] = [];
  for (const c of connections ?? []) {
    if (!isSocialNetwork(c.network)) continue;
    const caps = CAPABILITIES[c.network];
    // What the network allows is not always what Amplivid can post yet: say so now, not at posting time.
    const notBuilt = formatNotBuilt(c.network, formatForNetwork(format, caps));
    if (notBuilt) issues.push(`${c.display_name} (${caps.displayName}): ${notBuilt}`);
    for (const issue of validatePost(caps, {
      account: { network: c.network, kind: c.account_kind, remoteId: c.remote_id, displayName: c.display_name },
      format: formatForNetwork(format, caps),
      caption: input.caption,
      title: input.title,
      media,
      visibility: input.visibility,
      idempotencyKey: "check",
    })) {
      issues.push(`${c.display_name} (${caps.displayName}): ${issue.message}`);
    }
  }
  if (issues.length > 0 && input.when.mode !== "draft") {
    return { ok: false, error: "Fix these before posting:", issues };
  }
  return { ok: true, input: { ...input, connectionIds: [...new Set(input.connectionIds)] }, format, publishAt };
}

function mediaRows(postId: string, media: z.infer<typeof postInput>["media"], offset = 0) {
  return media.map((m, i) => ({
    post_id: postId,
    storage_path: m.path,
    kind: m.kind,
    mime_type: m.mimeType,
    size_bytes: m.sizeBytes,
    position: offset + i,
    width: m.width ?? null,
    height: m.height ?? null,
    duration_seconds: m.durationSeconds ?? null,
  }));
}

/** Saves a new post for the workspace: a draft, a scheduled post, one in the queue, or one that goes out now. */
export async function saveNewPost(supabase: Supabase, workspaceId: string, raw: PostInput): Promise<PostResult> {
  const checked = await checkPost(raw, workspaceId, supabase);
  if (!checked.ok) return checked;
  const { input, format, publishAt } = checked;

  const { data: post, error: postError } = await supabase
    .from("posts")
    .insert({
      workspace_id: workspaceId,
      caption: input.caption,
      title: input.title || null,
      format,
      visibility: input.visibility,
      campaign_id: input.campaignId ?? null,
      // Only a video can carry a sound.
      tiktok_sound: format === "video" ? (input.tiktokSound ?? null) : null,
    })
    .select("id")
    .single();
  if (postError || !post) {
    // The database refuses a campaign from another workspace or one that was just deleted.
    if (postError?.code === "23503") return { ok: false, error: CAMPAIGN_GONE };
    return { ok: false, error: "Couldn't save the post. Try again." };
  }

  const undo = async (message: string): Promise<PostResult> => {
    await supabase.from("posts").delete().eq("id", post.id);
    return { ok: false, error: message };
  };

  if (input.media.length) {
    const { error } = await supabase.from("post_media").insert(mediaRows(post.id, input.media));
    if (error) return undo("Couldn't attach your files. Try again.");
  }
  if (input.connectionIds.length) {
    const { error } = await supabase
      .from("post_targets")
      .insert(input.connectionIds.map((connection_id) => ({ post_id: post.id, connection_id })));
    if (error) return undo("Couldn't add those accounts. Try again.");
  }
  if (publishAt) {
    const { error } = await supabase
      .from("posts")
      .update({ status: "scheduled", publish_at: publishAt.toISOString() })
      .eq("id", post.id);
    if (error) return undo("Couldn't schedule the post. Try again.");
    if (input.when.mode === "now") runWorkerSoon();
  }
  if (input.when.mode === "queue") {
    const { error } = await supabase.rpc("queue_post", { p_post_id: post.id });
    if (error) return undo(queueError(error));
  }
  if (input.ideaId) {
    // The post is saved either way; an idea that stays open is only a loose end, so it is logged, not surfaced.
    const { error } = await supabase
      .from("content_ideas")
      .update({ status: "used", post_id: post.id })
      .eq("workspace_id", workspaceId)
      .eq("id", input.ideaId);
    if (error) console.error("Marking the idea as used failed", error);
  }
  return { ok: true, postId: post.id };
}

