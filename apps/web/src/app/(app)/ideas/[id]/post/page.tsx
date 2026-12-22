import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { NETWORK_LABELS } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { requireWorkspace } from "@/lib/auth";
import { availability } from "@/lib/networks";
import { getCampaign, getIdea, listCampaigns } from "@/lib/planner-data";
import { listConnections } from "@/lib/posts";
import { formatFor } from "@/lib/video";
import { IdeaPostMaker } from "./maker";

export const metadata: Metadata = { title: "Turn an idea into a post" };

async function Loaded({ params }: PageProps<"/ideas/[id]/post">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { workspace } = await requireWorkspace();
  const [idea, connections, campaigns] = await Promise.all([getIdea(workspace.id, id), listConnections(workspace.id), listCampaigns(workspace.id)]);
  if (!idea) notFound();
  if (idea.status !== "open") {
    return (
      <div className={ui.card}>
        <p className="mb-4">{idea.status === "used" ? "This idea has already been turned into a post." : "This idea was dropped. Bring it back to turn it into a post."}</p>
        <Link href="/ideas" className={ui.primary}>Back to ideas</Link>
      </div>
    );
  }
  // Read on its own: an archived campaign is not in the list above, and its ideas still carry its link.
  const campaign = idea.campaignId ? (campaigns.find((c) => c.id === idea.campaignId) ?? (await getCampaign(workspace.id, idea.campaignId))) : null;
  const usable = connections.filter((c) => c.status === "active" && availability(c.network) === "ready");
  return (
    <IdeaPostMaker
      workspaceId={workspace.id}
      aiEnabled={aiWritingEnabled()}
      idea={{
        id: idea.id,
        title: idea.title,
        notes: idea.notes,
        campaignId: idea.campaignId ?? undefined,
        campaignLink: campaign?.link ?? undefined,
      }}
      accounts={usable.map((c) => ({ id: c.id, name: c.displayName, networkLabel: NETWORK_LABELS[c.network], format: formatFor(c.network) }))}
      accountIds={connections.map((c) => c.id)}
      campaignIds={campaigns.map((c) => c.id)}
    />
  );
}

export default function IdeaPostPage(props: PageProps<"/ideas/[id]/post">) {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Turn an idea into a post</h1>
      <p className="mb-6 text-muted">
        Amplivid writes the post from your idea and builds it for you: a video for TikTok and YouTube, or a carousel for LinkedIn, Instagram and Facebook.
      </p>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded {...props} />
      </Suspense>
    </>
  );
}
