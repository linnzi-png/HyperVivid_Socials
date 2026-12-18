"use server";

import { after } from "next/server";
import { refresh } from "next/cache";
import { z } from "zod";
import { isSocialNetwork } from "@hypervivid/core";
import { CAPABILITIES, type MediaAsset, validatePost } from "@hypervivid/publishers";
import { requireWorkspace } from "@/lib/auth";
import { editError } from "@/lib/post-edit";
import { queueError } from "@/lib/queue";
import { tiktokSoundSchema } from "@/lib/tiktok-sound";
import { createClient } from "@/lib/supabase/server";
import { formatForNetwork, inferFormat } from "@/lib/publishing/format";
import { runWorker } from "@/lib/publishing/run";

const mediaInput = z.object({
  path: z.string().min(3).max(500),
  kind: z.enum(["image", "video"]),
  mimeType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSeconds: z.number().positive().optional(),
});

const postInput = z.object({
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
const CAMPAIGN_GONE = "That campaign no longer exists. Pick another one, or none.";

export type PostResult = { ok: true; postId: string } | { ok: false; error: string; issues?: string[] };

function runWorkerSoon() {
  after(async () => {
    try {
      await runWorker();
    } catch (error) {
      console.error("Publish worker run after scheduling failed", error);
    }
  });
}

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Checked = { ok: true; input: z.infer<typeof postInput>; format: ReturnType<typeof inferFormat>; publishAt: Date | null };

/** Everything that must hold before a post is saved or changed: shape, time, files, accounts and each network's limits. */
async function checkPost(raw: PostInput, workspaceId: string, supabase: Supabase): Promise<Checked | (PostResult & { ok: false })> {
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
    .select("id, network, account_kind, remote_id, display_name, status")
    .eq("workspace_id", workspaceId)
    .in("id", input.connectionIds.length ? input.connectionIds : ["00000000-0000-0000-0000-000000000000"]);
  if (connError) return { ok: false, error: "Couldn't load your accounts. Try again." };
  if ((connections ?? []).length !== new Set(input.connectionIds).size) {
    return { ok: false, error: "One of those accounts is no longer connected." };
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

export async function createPost(raw: PostInput): Promise<PostResult> {
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const checked = await checkPost(raw, workspace.id, supabase);
  if (!checked.ok) return checked;
  const { input, format, publishAt } = checked;

  const { data: post, error: postError } = await supabase
    .from("posts")
    .insert({
      workspace_id: workspace.id,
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
      .eq("workspace_id", workspace.id)
      .eq("id", input.ideaId);
    if (error) console.error("Marking the idea as used failed", error);
  }
  refresh();
  return { ok: true, postId: post.id };
}

/**
 * Changes a draft or a scheduled post that hasn't started going out. The
 * database makes the change in one step (`save_post_edit`), so the worker can
 * never pick the post up half-edited and two saves can't interleave. `loadedAt`
 * is the post's last-changed time as the editor loaded it; if someone saved it
 * since, this save is refused instead of overwriting their work.
 */
export async function updatePost(postId: string, loadedAt: string, raw: PostInput): Promise<PostResult> {
  if (!z.uuid().safeParse(postId).success) return { ok: false, error: "That post was not found." };
  if (!z.iso.datetime({ offset: true }).safeParse(loadedAt).success) return { ok: false, error: editError({ message: "post_changed" }) };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const checked = await checkPost(raw, workspace.id, supabase);
  if (!checked.ok) return checked;
  const { input, format, publishAt } = checked;

  // A campaign change is saved after the main save, never before it: a refused
  // save must leave the post exactly as it was. So the campaign is checked first
  // (it may have been deleted since the editor loaded) and moved last.
  let moveCampaign = false;
  if (input.campaignId !== undefined) {
    const { data: current, error: readError } = await supabase
      .from("posts")
      .select("campaign_id")
      .eq("workspace_id", workspace.id)
      .eq("id", postId)
      .maybeSingle();
    if (readError) return { ok: false, error: editError(readError) };
    if (!current) return { ok: false, error: editError({ message: "post_not_found" }) };
    moveCampaign = current.campaign_id !== input.campaignId;
    if (moveCampaign && input.campaignId) {
      const { data: campaign, error: campaignError } = await supabase
        .from("campaigns")
        .select("id")
        .eq("workspace_id", workspace.id)
        .eq("id", input.campaignId)
        .maybeSingle();
      if (campaignError) return { ok: false, error: editError(campaignError) };
      if (!campaign) return { ok: false, error: CAMPAIGN_GONE };
    }
  }

  // One transaction in the database: it locks the post and its accounts, refuses
  // if anything has started going out, and otherwise saves every change and the
  // schedule together. A refused or failed save leaves the post exactly as it was.
  const { data: removed, error } = await supabase.rpc("save_post_edit", {
    p_post_id: postId,
    p_expected_updated_at: loadedAt,
    p_caption: input.caption,
    p_title: input.title || null,
    p_format: format,
    p_visibility: input.visibility,
    // Order in the list is the order on the post.
    p_media: input.media.map((m) => ({
      storage_path: m.path,
      kind: m.kind,
      mime_type: m.mimeType,
      size_bytes: m.sizeBytes,
      width: m.width ?? null,
      height: m.height ?? null,
      duration_seconds: m.durationSeconds ?? null,
    })),
    p_connection_ids: input.connectionIds,
    p_publish_at: publishAt ? publishAt.toISOString() : null,
  });
  if (error) return { ok: false, error: editError(error) };

  // Files dropped from the post are only deleted once the save has gone through.
  const dropped = (removed ?? []) as string[];
  if (dropped.length) await supabase.storage.from("post-media").remove(dropped);
  if (publishAt && input.when.mode === "now") runWorkerSoon();

  // The edit above left the post a draft; the queue then gives it its time.
  // If that fails the changes are still saved, and the message says so.
  let queueFailed: string | null = null;
  if (input.when.mode === "queue") {
    const { error: queueFailure } = await supabase.rpc("queue_post", { p_post_id: postId });
    if (queueFailure) queueFailed = queueError(queueFailure);
  }

  let campaignFailed = false;
  if (moveCampaign) {
    const { error: moveError } = await supabase
      .from("posts")
      .update({ campaign_id: input.campaignId })
      .eq("workspace_id", workspace.id)
      .eq("id", postId);
    if (moveError) {
      console.error("Moving the post to its campaign failed", moveError);
      campaignFailed = true;
    }
  }
  refresh();
  // Everything else is saved by now, so the message says exactly what is left to do.
  if (queueFailed) return { ok: false, error: `Your changes were saved as a draft, but the post isn't in the queue. ${queueFailed}` };
  if (campaignFailed) return { ok: false, error: "Your changes were saved, but the campaign could not be changed. Reopen the post and pick the campaign again." };
  return { ok: true, postId };
}

const idInput = z.uuid();

async function setStatus(postId: string, patch: { status: "scheduled" | "cancelled" | "draft"; publish_at?: string }) {
  if (!idInput.safeParse(postId).success) return;
  await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("posts").update(patch).eq("id", postId);
  if (error) throw new Error(`Couldn't update the post: ${error.message}`);
  refresh();
}

export async function cancelPost(postId: string): Promise<void> {
  await setStatus(postId, { status: "cancelled" });
}

/** Re-arms failed (and cancelled) accounts and posts them now. Already published accounts are left alone. */
export async function retryPost(postId: string): Promise<void> {
  await setStatus(postId, { status: "scheduled", publish_at: new Date().toISOString() });
  runWorkerSoon();
}

/**
 * Deletes uploaded files the composer no longer wants, except any a saved
 * post uses. The composer can't tell on its own: a copy of an unsaved post in
 * a second tab still lists files that the first tab has since saved.
 */
export async function discardUploads(paths: string[]): Promise<void> {
  const parsed = z.array(z.string().min(1).max(300)).max(20).safeParse(paths);
  if (!parsed.success) return;
  const { workspace } = await requireWorkspace();
  const mine = parsed.data.filter((path) => path.startsWith(`${workspace.id}/uploads/`));
  if (!mine.length) return;
  const supabase = await createClient();
  const { data: used, error } = await supabase.from("post_media").select("storage_path").in("storage_path", mine);
  // Not knowing which files are in use, keep them all: a stray file costs less than a post without its video.
  if (error) return;
  const inUse = new Set((used ?? []).map((m) => m.storage_path as string));
  const unused = mine.filter((path) => !inUse.has(path));
  if (unused.length) await supabase.storage.from("post-media").remove(unused);
}

/** Returns a message for the person when the post could not be deleted. */
export async function deletePost(postId: string): Promise<{ error: string } | undefined> {
  if (!idInput.safeParse(postId).success) return { error: "That post was not found." };
  await requireWorkspace();
  const supabase = await createClient();
  const { data: media } = await supabase.from("post_media").select("storage_path").eq("post_id", postId);
  const { data: deleted, error } = await supabase.from("posts").delete().eq("id", postId).select("id");
  if (error) throw new Error(`Couldn't delete the post: ${error.message}`);
  // Row security skips a post that is being sent right now, without an error.
  // Its files must stay, because the worker still needs them.
  if (!deleted?.length) return { error: "This post is being sent right now, so it can't be deleted yet. Try again in a few minutes." };
  if (media?.length) await supabase.storage.from("post-media").remove(media.map((m) => m.storage_path));
  refresh();
  return undefined;
}
