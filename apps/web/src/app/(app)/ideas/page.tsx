import type { Metadata } from "next";
import { Suspense } from "react";
import { IdeaForm, IdeaList } from "@/components/app/ideas";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listCampaigns, listIdeas } from "@/lib/planner-data";

export const metadata: Metadata = { title: "Ideas" };

async function Loaded() {
  const { workspace } = await requireWorkspace();
  const [campaigns, ideas, dropped] = await Promise.all([
    listCampaigns(workspace.id),
    listIdeas(workspace.id),
    listIdeas(workspace.id, { status: "dropped", limit: 50 }),
  ]);
  const options = campaigns.map((c) => ({ id: c.id, name: c.name }));
  const open = ideas.filter((i) => i.status === "open");
  const used = ideas.filter((i) => i.status === "used");
  const groups = [
    ...campaigns.map((c) => ({ key: c.id, title: c.name, ideas: open.filter((i) => i.campaignId === c.id) })),
    {
      key: "none",
      title: campaigns.length ? "No campaign" : "Your ideas",
      // Ideas whose campaign was archived still need a home.
      ideas: open.filter((i) => !i.campaignId || !campaigns.some((c) => c.id === i.campaignId)),
    },
  ].filter((g) => g.ideas.length > 0);

  return (
    <div className="space-y-8">
      <section className={ui.card}>
        <IdeaForm campaigns={options} />
      </section>
      {groups.length === 0 ? <p className="text-muted">No open ideas. Save one above and it will wait here until you are ready to post it.</p> : null}
      {groups.map((group) => (
        <section key={group.key}>
          <h2 className={`${ui.h2} mb-3`}>{group.title}</h2>
          <IdeaList ideas={group.ideas} campaigns={options} empty="" />
        </section>
      ))}
      {used.length ? (
        <section>
          <h2 className={`${ui.h2} mb-3`}>Turned into posts</h2>
          <IdeaList ideas={used} campaigns={options} empty="" showCampaign={false} />
        </section>
      ) : null}
      {dropped.length ? (
        <section>
          <h2 className={`${ui.h2} mb-3`}>Dropped</h2>
          <IdeaList ideas={dropped} campaigns={options} empty="" showCampaign={false} />
        </section>
      ) : null}
    </div>
  );
}

export default function IdeasPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Ideas</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
    </>
  );
}
