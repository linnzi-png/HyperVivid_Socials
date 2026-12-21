"use client";

import { useActionState, useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { CAMPAIGN_COLORS, DEFAULT_CAMPAIGN_COLOR } from "@/lib/planner";
import type { CampaignView } from "@/lib/planner-data";
import { archiveCampaign, type CampaignState, createCampaign, deleteCampaign, updateCampaign } from "./actions";

const none: CampaignState = {};

/** Creates a campaign, or edits `campaign` when one is given. */
export function CampaignForm({ campaign }: { campaign?: CampaignView }) {
  const [state, action, pending] = useActionState(campaign ? updateCampaign.bind(null, campaign.id) : createCampaign, none);
  const [startsOn, setStartsOn] = useState(campaign?.startsOn ?? "");
  return (
    <form action={action} className="space-y-4">
      <div>
        <label htmlFor="campaign-name" className={ui.label}>Name</label>
        <input
          id="campaign-name"
          name="name"
          required
          maxLength={80}
          defaultValue={campaign?.name}
          className={ui.input}
          placeholder="For example: Spring launch"
        />
      </div>
      <div>
        <label htmlFor="campaign-goal" className={ui.label}>What do you want from it? <span className="font-normal text-muted">(optional)</span></label>
        <textarea
          id="campaign-goal"
          name="goal"
          rows={2}
          maxLength={500}
          defaultValue={campaign?.goal}
          className={ui.input}
          placeholder="For example: 200 sign-ups for the workshop"
        />
      </div>
      <div>
        <label htmlFor="campaign-link" className={ui.label}>Link <span className="font-normal text-muted">(optional)</span></label>
        <input
          id="campaign-link"
          name="link"
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={300}
          defaultValue={campaign?.link ?? ""}
          className={ui.input}
          placeholder="For example: yoursite.com"
        />
        <p className="mt-1 text-xs text-muted">
          Where this campaign sends people. Posts made from its ideas show it on the closing slide or scene and end their caption with it.
        </p>
      </div>
      <div className="flex flex-wrap gap-4">
        <div>
          <label htmlFor="campaign-start" className={ui.label}>Starts</label>
          <input
            id="campaign-start"
            name="startsOn"
            type="date"
            required
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
            className={ui.input}
          />
        </div>
        <div>
          <label htmlFor="campaign-end" className={ui.label}>Ends</label>
          <input id="campaign-end" name="endsOn" type="date" required min={startsOn || undefined} defaultValue={campaign?.endsOn} className={ui.input} />
        </div>
      </div>
      <fieldset>
        <legend className={ui.label}>Colour on the calendar</legend>
        <div className="flex flex-wrap gap-3">
          {CAMPAIGN_COLORS.map((c) => (
            <label key={c.value} className="flex cursor-pointer items-center gap-2 text-sm text-body">
              <input type="radio" name="color" value={c.value} defaultChecked={(campaign?.color ?? DEFAULT_CAMPAIGN_COLOR).toLowerCase() === c.value} />
              <span aria-hidden="true" className="size-3 rounded-full" style={{ background: c.value }} />
              {c.name}
            </label>
          ))}
        </div>
      </fieldset>
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={campaign ? ui.secondary : ui.primary}>
          {pending ? "Saving…" : campaign ? "Save changes" : "Create campaign"}
        </button>
        <p aria-live="polite" className="text-sm text-muted">{state.message ?? ""}</p>
      </div>
    </form>
  );
}

export function CampaignActions({ campaignId, archived }: { campaignId: string; archived: boolean }) {
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (fn: () => Promise<{ error: string } | void>) => {
    setProblem(null);
    start(async () => {
      const result = await fn();
      if (result) setProblem(result.error);
    });
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <button type="button" className={ui.secondary} disabled={pending} onClick={() => run(() => archiveCampaign(campaignId, !archived))}>
          {archived ? "Bring back from archive" : "Archive campaign"}
        </button>
        <button
          type="button"
          className={ui.danger}
          disabled={pending}
          onClick={() => {
            if (window.confirm("Delete this campaign? Its posts and ideas stay, without a campaign.")) run(() => deleteCampaign(campaignId));
          }}
        >
          Delete campaign
        </button>
      </div>
      {problem ? <p role="alert" className={ui.error}>{problem}</p> : null}
    </div>
  );
}
