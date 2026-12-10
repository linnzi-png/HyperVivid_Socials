import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { DEFAULT_CAMPAIGN_COLOR } from "@/lib/planner";
import { type CampaignView, listCampaigns } from "@/lib/planner-data";
import { CampaignForm } from "./forms";

export const metadata: Metadata = { title: "Campaigns" };

const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function CampaignCards({ campaigns }: { campaigns: CampaignView[] }) {
  return (
    <ul className="space-y-3">
      {campaigns.map((c) => (
        <li key={c.id}>
          <Link href={`/campaigns/${c.id}`} className={`${ui.card} block hover:border-line-strong`}>
            <span className="flex items-center gap-2 text-ink">
              <span aria-hidden="true" className="size-3 rounded-full" style={{ background: c.color ?? DEFAULT_CAMPAIGN_COLOR }} />
              <span className="font-semibold">{c.name}</span>
            </span>
            <span className="mt-1 block text-sm text-muted">{day(c.startsOn)} to {day(c.endsOn)}</span>
            {c.goal ? <span className="mt-1 block text-sm text-body">{c.goal}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

async function Loaded() {
  const { workspace } = await requireWorkspace();
  const all = await listCampaigns(workspace.id, { includeArchived: true });
  const active = all.filter((c) => !c.archived);
  const archived = all.filter((c) => c.archived);
  return (
    <div className="space-y-8">
      <section>
        {active.length ? (
          <CampaignCards campaigns={active} />
        ) : (
          <p className="text-muted">
            A campaign groups the posts and ideas for one push, like a launch or a series, and shows on your calendar. Create your first one below.
          </p>
        )}
      </section>
      <section className={ui.card}>
        <h2 className={`${ui.h2} mb-4`}>New campaign</h2>
        <CampaignForm />
      </section>
      {archived.length ? (
        <section>
          <h2 className={`${ui.h2} mb-3`}>Archived</h2>
          <CampaignCards campaigns={archived} />
        </section>
      ) : null}
    </div>
  );
}

export default function CampaignsPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Campaigns</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
    </>
  );
}
