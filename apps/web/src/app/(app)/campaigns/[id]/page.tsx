import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { IdeaForm, IdeaList } from "@/components/app/ideas";
import { PostList } from "@/components/app/post-list";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { getCampaign, listIdeas, listPlannerPosts } from "@/lib/planner-data";
import { listPosts } from "@/lib/posts";
import { getTimeZone } from "@/lib/queue-data";
import { loadResearch, researchReady } from "@/lib/research-data";
import { CampaignActions, CampaignForm } from "../forms";
import { Competitors } from "./competitors";

export const metadata: Metadata = { title: "Campaign" };

async function Loaded({ params }: PageProps<"/campaigns/[id]">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { workspace } = await requireWorkspace();
  const campaign = await getCampaign(workspace.id, id);
  if (!campaign) notFound();
  const [posts, plan, ideas, research, ready, timeZone] = await Promise.all([
    listPosts(workspace.id, 100, { campaignId: id }),
    listPlannerPosts(workspace.id, { campaignId: id }),
    listIdeas(workspace.id, { campaignId: id }),
    loadResearch(workspace.id, id),
    researchReady(workspace.id),
    getTimeZone(workspace.id),
  ]);
  const count = (state: string) => plan.filter((p) => p.state === state).length;
  const record = [
    { label: "Published", value: count("published") },
    { label: "Scheduled", value: count("scheduled") },
    { label: "Drafts", value: count("draft") },
    { label: "Failed", value: count("failed") },
    { label: "Open ideas", value: ideas.filter((i) => i.status === "open").length },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className={ui.h1}>{campaign.name}</h1>
        <Link href={`/compose?campaign=${campaign.id}`} className={ui.primary}>Create a post for this campaign</Link>
      </div>
      {campaign.archived ? <p className={ui.note}>This campaign is archived, so it is hidden from your calendar.</p> : null}

      <section aria-labelledby="record-heading">
        <h2 id="record-heading" className={`${ui.h2} mb-3`}>Record</h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {record.map((r) => (
            <div key={r.label} className={ui.card}>
              <dt className="text-sm text-muted">{r.label}</dt>
              <dd className="font-display text-2xl font-semibold text-ink">{r.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <h2 className={`${ui.h2} mb-3`}>Posts</h2>
        <PostList posts={posts} empty="No posts in this campaign yet." />
      </section>

      <section>
        <h2 className={`${ui.h2} mb-3`}>Ideas</h2>
        <div className={`${ui.card} mb-3`}>
          <IdeaForm campaigns={[]} campaignId={campaign.id} />
        </div>
        <IdeaList ideas={ideas} campaigns={[]} empty="No ideas for this campaign yet." showCampaign={false} />
      </section>

      <Competitors campaignId={campaign.id} ready={ready} state={research.state} posts={research.posts} timeZone={timeZone} />

      <section className={ui.card}>
        <h2 className={`${ui.h2} mb-4`}>Campaign details</h2>
        <CampaignForm campaign={campaign} />
      </section>

      <CampaignActions campaignId={campaign.id} archived={campaign.archived} />
    </div>
  );
}

export default function CampaignPage(props: PageProps<"/campaigns/[id]">) {
  return (
    <>
      <p className="mb-4 text-sm">
        <Link href="/campaigns" className="text-body underline hover:text-ink">All campaigns</Link>
      </p>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded {...props} />
      </Suspense>
    </>
  );
}
