"use server";

import { MIXED_CLIENTS, mixesClients } from "@/lib/clients";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { editError } from "@/lib/post-edit";
import { CAMPAIGN_GONE, checkPost, runWorkerSoon, saveNewPost, type PostInput as SaveInput, type PostResult as SaveResult } from "@/lib/post-save";
import { queueError } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export type PostInput = SaveInput;
export type PostResult = SaveResult;

export async function createPost(raw: PostInput): Promise<PostResult> {
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const result = await saveNewPost(supabase, workspace.id, raw);
  if (result.ok) refresh();
  return result;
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
export async function retryPost(postId: string): Promise<{ error: string } | undefined> {
  if (!idInput.safeParse(postId).success) return { error: "That post was not found." };
  await requireWorkspace();
  const supabase = await createClient();
  // An account may have moved to another client since this post was written.
  const { data: targets, error } = await supabase.from("post_targets").select("social_connections!inner(brand_id)").eq("post_id", postId);
  if (error) return { error: "Couldn't check this post's accounts. Try again." };
  const accounts = (targets ?? []).map((t) => {
    const conn = t.social_connections as unknown as { brand_id: string | null } | { brand_id: string | null }[];
    return { clientId: (Array.isArray(conn) ? conn[0]?.brand_id : conn.brand_id) ?? null };
  });
  if (mixesClients(accounts)) return { error: `${MIXED_CLIENTS} Edit the post to choose one client's accounts.` };
  await setStatus(postId, { status: "scheduled", publish_at: new Date().toISOString() });
  runWorkerSoon();
  return undefined;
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
