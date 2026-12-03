"use server";

import { after } from "next/server";
import { refresh } from "next/cache";
import { z } from "zod";
import { isSocialNetwork } from "@hypervivid/core";
import { CAPABILITIES, type MediaAsset, validatePost } from "@hypervivid/publishers";
import { requireWorkspace } from "@/lib/auth";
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
  when: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("draft") }),
    z.object({ mode: z.literal("now") }),
    z.object({ mode: z.literal("schedule"), at: z.iso.datetime({ offset: true }) }),
  ]),
});

export type PostInput = z.infer<typeof postInput>;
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

export async function createPost(raw: PostInput): Promise<PostResult> {
  const parsed = postInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That post isn't valid." };
  const input = parsed.data;
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();

  if (input.when.mode !== "draft" && input.connectionIds.length === 0) {
    return { ok: false, error: "Pick at least one account to post to." };
  }
  if (input.media.some((m) => !m.path.startsWith(`${workspace.id}/`))) {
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
    .eq("workspace_id", workspace.id)
    .in("id", input.connectionIds.length ? input.connectionIds : ["00000000-0000-0000-0000-000000000000"]);
  if (connError) return { ok: false, error: "Couldn't load your accounts. Try again." };
  if ((connections ?? []).length !== input.connectionIds.length) {
    return { ok: false, error: "One of those accounts is no longer connected." };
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

  const { data: post, error: postError } = await supabase
    .from("posts")
    .insert({
      workspace_id: workspace.id,
      caption: input.caption,
      title: input.title || null,
      format,
      visibility: input.visibility,
    })
    .select("id")
    .single();
  if (postError || !post) return { ok: false, error: "Couldn't save the post. Try again." };

  const undo = async (message: string): Promise<PostResult> => {
    await supabase.from("posts").delete().eq("id", post.id);
    return { ok: false, error: message };
  };

  if (input.media.length) {
    const { error } = await supabase.from("post_media").insert(
      input.media.map((m, position) => ({
        post_id: post.id,
        storage_path: m.path,
        kind: m.kind,
        mime_type: m.mimeType,
        size_bytes: m.sizeBytes,
        position,
        width: m.width ?? null,
        height: m.height ?? null,
        duration_seconds: m.durationSeconds ?? null,
      })),
    );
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
  refresh();
  return { ok: true, postId: post.id };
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
