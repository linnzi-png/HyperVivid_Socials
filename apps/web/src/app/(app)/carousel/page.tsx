import type { Metadata } from "next";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { requireWorkspace } from "@/lib/auth";
import { listCampaigns } from "@/lib/planner-data";
import { listConnections } from "@/lib/posts";
import { CarouselMaker } from "./maker";

export const metadata: Metadata = { title: "Carousel" };

async function Maker() {
  const { workspace } = await requireWorkspace();
  const [connections, campaigns] = await Promise.all([listConnections(workspace.id), listCampaigns(workspace.id)]);
  return (
    <CarouselMaker
      workspaceId={workspace.id}
      aiEnabled={aiWritingEnabled()}
      accountIds={connections.map((c) => c.id)}
      campaignIds={campaigns.map((c) => c.id)}
    />
  );
}

export default function CarouselPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Script to carousel</h1>
      <p className="mb-6 text-muted">
        Paste a script and get a set of swipeable slides. Edit the words, pick a look, then send the slides to a new post.
      </p>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Maker />
      </Suspense>
    </>
  );
}
