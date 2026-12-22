import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CAPABILITIES } from "@hypervivid/publishers";
import { ui } from "@/components/app/ui";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { requireWorkspace } from "@/lib/auth";
import { MAX_FEEDS } from "@/lib/feeds";
import { listFeeds } from "@/lib/feeds-data";
import { listCampaigns } from "@/lib/planner-data";
import { listConnections } from "@/lib/posts";
import { getTimeZone, listSlots } from "@/lib/queue-data";
import { Feeds } from "./feeds";

export const metadata: Metadata = { title: "Post from your blog or changelog" };

async function Loaded() {
  const { workspace } = await requireWorkspace();
  const [all, campaigns, slots, feeds, timeZone] = await Promise.all([
    listConnections(workspace.id),
    listCampaigns(workspace.id),
    listSlots(workspace.id),
    listFeeds(workspace.id),
    getTimeZone(workspace.id),
  ]);
  const connections = all.filter((c) => c.status === "active");
  if (connections.length === 0 && feeds.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to follow your feed.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }
  const queueIds = new Set(slots.map((s) => s.connectionId));
  return (
    <Feeds
      feeds={feeds}
      accounts={connections.map((c) => ({
        id: c.id,
        name: c.displayName,
        networkName: CAPABILITIES[c.network].displayName,
        needsMedia: CAPABILITIES[c.network].requiresMedia,
        hasQueue: queueIds.has(c.id),
      }))}
      campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
      aiOn={aiWritingEnabled()}
      maxFeeds={MAX_FEEDS}
      timeZone={timeZone ?? "UTC"}
    />
  );
}

export default function FeedsPage() {
  return (
    <>
      <p className="mb-2 text-sm"><Link href="/shipped" className="text-cyan hover:underline">← Tell me what you shipped</Link></p>
      <h1 className={`${ui.h1} mb-2`}>Post from your blog or changelog</h1>
      <p className="mb-6 max-w-2xl text-body">
        Give Amplivid your blog or changelog feed. Each new entry becomes a draft for every account you pick, or takes your next open posting time. Amplivid looks for new entries about once an hour.
      </p>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
    </>
  );
}
