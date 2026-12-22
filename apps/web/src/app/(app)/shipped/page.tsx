import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CAPABILITIES } from "@hypervivid/publishers";
import { ui } from "@/components/app/ui";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { requireWorkspace } from "@/lib/auth";
import { listCampaigns } from "@/lib/planner-data";
import { listConnections } from "@/lib/posts";
import { listSlots } from "@/lib/queue-data";
import { ShippedMaker } from "./maker";

export const metadata: Metadata = { title: "Tell me what you shipped" };

async function Loaded() {
  const { workspace } = await requireWorkspace();
  const [all, campaigns, slots] = await Promise.all([
    listConnections(workspace.id),
    listCampaigns(workspace.id),
    listSlots(workspace.id),
  ]);
  const connections = all.filter((c) => c.status === "active");
  if (connections.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to announce what you shipped.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }
  if (!aiWritingEnabled()) {
    return <p className={ui.note}>AI writing isn&apos;t switched on yet, so drafts can&apos;t be written here. You can still write a post yourself in Create.</p>;
  }
  const queueIds = new Set(slots.map((s) => s.connectionId));
  return (
    <ShippedMaker
      accounts={connections.map((c) => ({
        id: c.id,
        network: c.network,
        name: c.displayName,
        networkName: CAPABILITIES[c.network].displayName,
        needsMedia: CAPABILITIES[c.network].requiresMedia,
        captionLimit: Math.min(2200, CAPABILITIES[c.network].maxCaptionLength),
        hasQueue: queueIds.has(c.id),
      }))}
      campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}

export default function ShippedPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Tell me what you shipped</h1>
      <p className="mb-6 max-w-2xl text-body">
        Describe your release in a sentence. Amplivid writes a draft for each of your networks. Nothing is posted until you approve it.
      </p>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
      <p className="mt-8 max-w-3xl text-sm text-body">
        Have a blog or a changelog? <Link href="/shipped/feeds" className="text-cyan hover:underline">Post from its feed automatically</Link>, so each new entry becomes a draft without you typing anything.
      </p>
    </>
  );
}
