import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { IdeaForm, IdeaList } from "@/components/app/ideas";
import { GoalCard, PlannerCalendar } from "@/components/app/planner";
import { PostList } from "@/components/app/post-list";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { getWeeklyGoal, listCampaigns, listIdeas, listPlannerPosts } from "@/lib/planner-data";
import { listConnections, listPosts } from "@/lib/posts";

export const metadata: Metadata = { title: "Home" };

async function Overview() {
  const { workspace } = await requireWorkspace();
  const [connections, posts, plan, campaigns, ideas, goal] = await Promise.all([
    listConnections(workspace.id),
    listPosts(workspace.id, 100),
    listPlannerPosts(workspace.id),
    listCampaigns(workspace.id),
    listIdeas(workspace.id, { status: "open", limit: 5 }),
    getWeeklyGoal(workspace.id),
  ]);
  const needsAttention = posts.filter((p) => p.targets.some((t) => t.status === "failed")).slice(0, 5);
  const reconnect = connections.filter((c) => c.status === "needs_reconnect");
  const options = campaigns.map((c) => ({ id: c.id, name: c.name }));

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

      <GoalCard goal={goal} posts={plan} />
      <PlannerCalendar posts={plan} campaigns={campaigns} />

      <section>
        <div className="mb-3 flex items-center justify-between gap-4">
          <h2 className={ui.h2}>Ideas to post next</h2>
          <Link href="/ideas" className="text-sm font-semibold text-body underline hover:text-ink">All ideas</Link>
        </div>
        <div className={`${ui.card} mb-3`}>
          <IdeaForm campaigns={options} compact />
        </div>
        <IdeaList ideas={ideas} campaigns={options} empty="No ideas saved yet. Jot one down whenever it comes to you." showCampaign={false} />
      </section>
    </div>
  );
}

export default function HomePage() {
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className={ui.h1}>Your plan</h1>
        <div className="flex gap-3">
          <Link href="/campaigns" className={ui.secondary}>Campaigns</Link>
          <Link href="/compose" className={ui.primary}>Create a post</Link>
        </div>
      </div>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Overview />
      </Suspense>
    </>
  );
}
