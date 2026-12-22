import "server-only";
import type { SocialNetwork } from "@hypervivid/core";
import { createClient } from "@/lib/supabase/server";

export type TargetStatus = "draft" | "scheduled" | "publishing" | "processing" | "published" | "failed" | "cancelled";

export interface PostTargetView {
  id: string;
  network: SocialNetwork;
  status: TargetStatus;
  accountName: string | null;
  lastError: string | null;
  remoteUrl: string | null;
  publishedAt: string | null;
  nextCheckAt: string | null;
}

export interface PostView {
  id: string;
  caption: string;
  title: string | null;
  status: "draft" | "scheduled" | "cancelled";
  publishAt: string | null;
  createdAt: string;
  mediaCount: number;
  targets: PostTargetView[];
}

export interface ConnectionView {
  id: string;
  network: SocialNetwork;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  status: "active" | "needs_reconnect";
  /** The client this account is kept under, or null for none. */
  clientId: string | null;
}

/** Posts in the workspace, newest scheduled time first. RLS limits this to the caller's workspaces. */
export async function listPosts(workspaceId: string, limit = 50, { campaignId }: { campaignId?: string } = {}): Promise<PostView[]> {
  const supabase = await createClient();
  let query = supabase
    .from("posts")
    .select(
      "id, caption, title, status, publish_at, created_at, post_media (id), post_targets (id, network, status, last_error, remote_url, published_at, next_check_at, social_connections (display_name))",
    )
    .eq("workspace_id", workspaceId)
    .order("publish_at", { ascending: false, nullsFirst: true })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (campaignId) query = query.eq("campaign_id", campaignId);
  const { data, error } = await query;
  if (error) throw new Error(`Could not load posts: ${error.message}`);
  return (data ?? []).map((p) => ({
    id: p.id,
    caption: p.caption,
    title: p.title,
    status: p.status,
    publishAt: p.publish_at,
    createdAt: p.created_at,
    mediaCount: p.post_media?.length ?? 0,
    targets: (p.post_targets ?? []).map((t: Record<string, unknown>) => ({
      id: t.id as string,
      network: t.network as SocialNetwork,
      status: t.status as TargetStatus,
      accountName: (t.social_connections as { display_name: string } | null)?.display_name ?? null,
      lastError: t.last_error as string | null,
      remoteUrl: t.remote_url as string | null,
      publishedAt: t.published_at as string | null,
      nextCheckAt: t.next_check_at as string | null,
    })),
  }));
}

export async function listConnections(workspaceId: string): Promise<ConnectionView[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("social_connections")
    .select("id, network, display_name, handle, avatar_url, status, brand_id")
    .eq("workspace_id", workspaceId)
    .order("network")
    .order("display_name");
  if (error) throw new Error(`Could not load connected accounts: ${error.message}`);
  return (data ?? []).map((c) => ({
    id: c.id,
    network: c.network,
    displayName: c.display_name,
    handle: c.handle,
    avatarUrl: c.avatar_url,
    status: c.status,
    clientId: c.brand_id,
  }));
}

/** One line for a post's overall state, from its targets. */
export function summarize(post: PostView): { label: string; tone: "muted" | "cyan" | "green" | "red" | "yellow" } {
  const s = post.targets.map((t) => t.status);
  if (post.status === "cancelled") return { label: "Cancelled", tone: "muted" };
  if (post.status === "draft") return { label: "Draft", tone: "muted" };
  if (s.length === 0) return { label: "No accounts picked", tone: "yellow" };
  if (s.every((x) => x === "published")) return { label: "Published", tone: "green" };
  if (s.some((x) => x === "publishing" || x === "processing")) return { label: "Publishing", tone: "cyan" };
  if (s.some((x) => x === "failed")) {
    return { label: s.some((x) => x === "published") ? "Partly published" : "Failed", tone: "red" };
  }
  return { label: "Scheduled", tone: "cyan" };
}

export interface EditablePost {
  id: string;
  caption: string;
  title: string | null;
  visibility: "public" | "private";
  status: "draft" | "scheduled" | "cancelled";
  publishAt: string | null;
  campaignId: string | null;
  /** When the post last changed, exactly as the database gave it. Sent back on save to detect a newer change. */
  updatedAt: string;
  connectionIds: string[];
  targetStatuses: TargetStatus[];
  media: {
    path: string;
    kind: "image" | "video";
    mimeType: string;
    sizeBytes: number;
    width?: number;
    height?: number;
    durationSeconds?: number;
  }[];
}

/** One post with everything the composer needs to reopen it, or null when it isn't in this workspace. */
export async function getPostForEdit(workspaceId: string, postId: string): Promise<EditablePost | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("posts")
    .select(
      "id, caption, title, visibility, status, publish_at, updated_at, campaign_id, post_targets (connection_id, status), post_media (storage_path, kind, mime_type, size_bytes, position, width, height, duration_seconds)",
    )
    .eq("workspace_id", workspaceId)
    .eq("id", postId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the post: ${error.message}`);
  if (!data) return null;
  const targets = (data.post_targets ?? []) as { connection_id: string | null; status: TargetStatus }[];
  const media = [...((data.post_media ?? []) as Record<string, unknown>[])].sort(
    (a, b) => (a.position as number) - (b.position as number),
  );
  return {
    id: data.id,
    caption: data.caption,
    title: data.title,
    visibility: data.visibility === "public" ? "public" : "private",
    status: data.status,
    publishAt: data.publish_at,
    campaignId: data.campaign_id,
    updatedAt: data.updated_at,
    connectionIds: targets.flatMap((t) => (t.connection_id ? [t.connection_id] : [])),
    targetStatuses: targets.map((t) => t.status),
    media: media.map((m) => ({
      path: m.storage_path as string,
      kind: m.kind as "image" | "video",
      mimeType: m.mime_type as string,
      sizeBytes: Number(m.size_bytes),
      width: (m.width as number | null) ?? undefined,
      height: (m.height as number | null) ?? undefined,
      durationSeconds: m.duration_seconds == null ? undefined : Number(m.duration_seconds),
    })),
  };
}
