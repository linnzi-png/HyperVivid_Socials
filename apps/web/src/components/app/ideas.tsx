"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { addIdea, deleteIdea, type IdeaState, setIdeaCampaign, setIdeaStatus } from "@/app/(app)/ideas/actions";
import { ui } from "@/components/app/ui";
import type { IdeaView } from "@/lib/planner-data";

interface CampaignOption {
  id: string;
  name: string;
}

const none: IdeaState = {};

/** Saves an idea. With `campaignId` the idea goes straight into that campaign; otherwise the creator can pick one. */
export function IdeaForm({ campaigns, campaignId, compact = false }: { campaigns: CampaignOption[]; campaignId?: string; compact?: boolean }) {
  const [state, action, pending] = useActionState(addIdea, none);
  return (
    // Keyed on the last save so a saved idea clears the form for the next one.
    <form key={state.savedAt ?? 0} action={action} className="space-y-3">
      <div>
        <label htmlFor="idea-title" className={ui.label}>New idea</label>
        <input
          id="idea-title"
          name="title"
          required
          maxLength={200}
          className={ui.input}
          placeholder="For example: three mistakes I made in my first year"
        />
      </div>
      {compact ? null : (
        <div>
          <label htmlFor="idea-notes" className={ui.label}>Notes <span className="font-normal text-muted">(optional)</span></label>
          <textarea id="idea-notes" name="notes" rows={3} maxLength={5000} className={ui.input} />
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        {campaignId ? (
          <input type="hidden" name="campaignId" value={campaignId} />
        ) : campaigns.length ? (
          <div className="min-w-48">
            <label htmlFor="idea-campaign" className={ui.label}>Campaign</label>
            <select id="idea-campaign" name="campaignId" defaultValue="" className={ui.input}>
              <option value="">No campaign</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        ) : null}
        <button type="submit" disabled={pending} className={ui.secondary}>{pending ? "Saving…" : "Save idea"}</button>
      </div>
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
    </form>
  );
}

function IdeaRow({ idea, campaigns, showCampaign }: { idea: IdeaView; campaigns: CampaignOption[]; showCampaign: boolean }) {
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (fn: () => Promise<{ error: string } | void>) => {
    setProblem(null);
    start(async () => {
      const result = await fn();
      if (result) setProblem(result.error);
    });
  };
  const button = "text-sm font-semibold text-body underline hover:text-ink disabled:opacity-50";
  return (
    <li className={ui.card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-1 text-ink">{idea.title}</p>
        {idea.status !== "open" ? (
          <span className="rounded-full bg-raised px-2.5 py-1 text-xs font-semibold text-body">
            {idea.status === "used" ? "Turned into a post" : "Dropped"}
          </span>
        ) : null}
      </div>
      {idea.notes ? <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{idea.notes}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-4">
        {idea.status === "open" ? (
          <Link href={`/compose?idea=${idea.id}`} className={button}>Turn into a post</Link>
        ) : null}
        {idea.status === "open" ? (
          <button type="button" className={button} disabled={pending} onClick={() => run(() => setIdeaStatus(idea.id, "dropped"))}>
            Drop
          </button>
        ) : null}
        {idea.status === "dropped" ? (
          <button type="button" className={button} disabled={pending} onClick={() => run(() => setIdeaStatus(idea.id, "open"))}>
            Bring back
          </button>
        ) : null}
        <button
          type="button"
          className={button}
          disabled={pending}
          onClick={() => {
            if (window.confirm("Delete this idea?")) run(() => deleteIdea(idea.id));
          }}
        >
          Delete
        </button>
        {showCampaign && campaigns.length ? (
          <label className="ml-auto flex items-center gap-2 text-sm text-muted">
            Campaign
            <select
              value={idea.campaignId ?? ""}
              disabled={pending}
              onChange={(e) => run(() => setIdeaCampaign(idea.id, e.target.value || null))}
              className="rounded-lg border border-line-strong bg-sunken px-2 py-1.5 text-ink"
            >
              <option value="">None</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {problem ? <p role="alert" className={`${ui.error} mt-3`}>{problem}</p> : null}
    </li>
  );
}

export function IdeaList({
  ideas,
  campaigns,
  empty,
  showCampaign = true,
}: {
  ideas: IdeaView[];
  campaigns: CampaignOption[];
  empty: string;
  showCampaign?: boolean;
}) {
  if (ideas.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul className="space-y-3">
      {ideas.map((idea) => (
        <IdeaRow key={idea.id} idea={idea} campaigns={campaigns} showCampaign={showCampaign} />
      ))}
    </ul>
  );
}
