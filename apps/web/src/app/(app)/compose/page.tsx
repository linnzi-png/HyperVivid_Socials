import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { availability } from "@/lib/networks";
import { getIdea, listCampaigns } from "@/lib/planner-data";
import { listClients } from "@/lib/clients-data";
import { listConnections } from "@/lib/posts";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { listSlots } from "@/lib/queue-data";
import { Composer } from "./composer";

export const metadata: Metadata = { title: "Create a post" };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Where the planner sent the creator from: `?idea=`, `?campaign=` and `?date=` are all optional. */
async function Loaded({ searchParams }: PageProps<"/compose">) {
  const query = await searchParams;
  const ideaId = z.uuid().safeParse(one(query.idea)).data;
  const campaignParam = z.uuid().safeParse(one(query.campaign)).data;
  const date = z.iso.date().safeParse(one(query.date)).data;

  const { workspace } = await requireWorkspace();
  const [all, clients, campaigns, idea, slots] = await Promise.all([
    listConnections(workspace.id),
    listClients(workspace.id),
    listCampaigns(workspace.id),
    ideaId ? getIdea(workspace.id, ideaId) : null,
    listSlots(workspace.id),
  ]);
  const connections = all.filter((c) => c.status === "active");
  const openIdea = idea?.status === "open" ? idea : null;
  const campaignId = [openIdea?.campaignId, campaignParam].find((id) => id && campaigns.some((c) => c.id === id));
  if (connections.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to create your post.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }
  return (
    <Composer
      aiEnabled={aiWritingEnabled()}
      queueAccountIds={[...new Set(slots.map((s) => s.connectionId))]}
      campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
      start={{
        caption: openIdea ? [openIdea.title, openIdea.notes].filter(Boolean).join("\n\n") : undefined,
        ideaId: openIdea?.id,
        campaignId: campaignId ?? undefined,
        date,
      }}
      workspaceId={workspace.id}
      clients={clients}
      accounts={connections.map((c) => ({
        id: c.id,
        network: c.network,
        name: c.displayName,
        clientId: c.clientId,
        ready: availability(c.network) === "ready",
      }))}
    />
  );
}

export default function ComposePage(props: PageProps<"/compose">) {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Create a post</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded {...props} />
      </Suspense>
    </>
  );
}
