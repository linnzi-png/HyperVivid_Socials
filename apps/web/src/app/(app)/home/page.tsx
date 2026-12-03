import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PostList } from "@/components/app/post-list";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listConnections, listPosts } from "@/lib/posts";

export const metadata: Metadata = { title: "Home" };

async function Overview() {
  const { workspace } = await requireWorkspace();
  const [connections, posts] = await Promise.all([listConnections(workspace.id), listPosts(workspace.id, 100)]);
  const upcoming = posts
    .filter((p) => p.status === "scheduled" && p.targets.some((t) => t.status === "scheduled"))
    .sort((a, b) => (a.publishAt ?? "").localeCompare(b.publishAt ?? ""))
    .slice(0, 5);
  const needsAttention = posts.filter((p) => p.targets.some((t) => t.status === "failed")).slice(0, 5);
  const reconnect = connections.filter((c) => c.status === "needs_reconnect");

  return (
    <div className="space-y-8">
      {connections.length === 0 ? (
        <section className={ui.card}>
          <h2 className={`${ui.h2} mb-2`}>Start by connecting an account</h2>
          <p className="mb-4">Connect TikTok, YouTube or LinkedIn so Amplivid can post for you.</p>
          <Link href="/accounts" className={ui.primary}>Connect an account</Link>
        </section>
      ) : null}
      {reconnect.length ? (
        <p role="alert" className={ui.error}>
          {reconnect.map((c) => c.displayName).join(", ")} need{reconnect.length === 1 ? "s" : ""} reconnecting.{" "}
          <Link href="/accounts" className="underline">Go to accounts</Link>
        </p>
      ) : null}
      {needsAttention.length ? (
        <section>
          <h2 className={`${ui.h2} mb-3`}>Needs your attention</h2>
          <PostList posts={needsAttention} empty="" />
        </section>
      ) : null}
      <section>
        <h2 className={`${ui.h2} mb-3`}>Coming up</h2>
        <PostList posts={upcoming} empty="Nothing scheduled. Create a post to fill your week." />
      </section>
    </div>
  );
}

export default function HomePage() {
  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className={ui.h1}>Your week</h1>
        <Link href="/compose" className={ui.primary}>Create a post</Link>
      </div>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Overview />
      </Suspense>
    </>
  );
}
