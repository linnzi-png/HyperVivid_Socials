import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { availability } from "@/lib/networks";
import { listConnections } from "@/lib/posts";
import { aiWritingEnabled } from "@/lib/ai/claude";
import { Composer } from "./composer";

export const metadata: Metadata = { title: "Create a post" };

async function Loaded() {
  const { workspace } = await requireWorkspace();
  const connections = (await listConnections(workspace.id)).filter((c) => c.status === "active");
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
      workspaceId={workspace.id}
      accounts={connections.map((c) => ({
        id: c.id,
        network: c.network,
        name: c.displayName,
        ready: availability(c.network) === "ready",
      }))}
    />
  );
}

export default function ComposePage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Create a post</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
    </>
  );
}
