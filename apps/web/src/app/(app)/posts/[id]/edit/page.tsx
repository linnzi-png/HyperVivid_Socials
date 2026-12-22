import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { availability } from "@/lib/networks";
import { isEditable } from "@/lib/post-edit";
import { listCampaigns } from "@/lib/planner-data";
import { listClients } from "@/lib/clients-data";
import { getPostForEdit, listConnections } from "@/lib/posts";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { listSlots } from "@/lib/queue-data";
import { Composer } from "../../../compose/composer";

export const metadata: Metadata = { title: "Edit post" };

async function Loaded({ params }: PageProps<"/posts/[id]/edit">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { workspace } = await requireWorkspace();
  const [post, connections, clients, allCampaigns, slots] = await Promise.all([
    getPostForEdit(workspace.id, id),
    listConnections(workspace.id),
    listClients(workspace.id),
    listCampaigns(workspace.id, { includeArchived: true }),
    listSlots(workspace.id),
  ]);
  if (!post) notFound();

  if (!isEditable(post.status, post.targetStatuses)) {
    return (
      <div className={ui.card}>
        <p className="mb-4">This post has already started going out, so it can&apos;t be changed. You can create a new post instead.</p>
        <Link href="/posts" className={ui.secondary}>Back to posts</Link>
      </div>
    );
  }

  // Accounts that need reconnecting stay listed when the post already uses them, so saving doesn't silently drop them.
  const accounts = connections.filter((c) => c.status === "active" || post.connectionIds.includes(c.id));
  // An archived campaign stays in the list while this post is in it, so saving doesn't quietly take the post out.
  const campaigns = allCampaigns.filter((c) => !c.archived || c.id === post.campaignId);
  return (
    <Composer
      aiEnabled={aiWritingEnabled()}
      queueAccountIds={[...new Set(slots.map((s) => s.connectionId))]}
      campaigns={campaigns.map((c) => ({ id: c.id, name: c.archived ? `${c.name} (archived)` : c.name }))}
      workspaceId={workspace.id}
      clients={clients}
      accounts={accounts.map((c) => ({ id: c.id, network: c.network, name: c.displayName, ready: availability(c.network) === "ready", clientId: c.clientId }))}
      initial={{
        postId: post.id,
        updatedAt: post.updatedAt,
        caption: post.caption,
        title: post.title ?? "",
        visibility: post.visibility,
        connectionIds: post.connectionIds,
        publishAt: post.status === "scheduled" ? post.publishAt : null,
        campaignId: post.campaignId,
        media: post.media.map((m, i) => ({ ...m, name: `${m.kind === "video" ? "Video" : "Image"} ${i + 1}` })),
      }}
    />
  );
}

export default function EditPostPage(props: PageProps<"/posts/[id]/edit">) {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Edit post</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded {...props} />
      </Suspense>
    </>
  );
}
