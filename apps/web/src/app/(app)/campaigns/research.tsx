"use client";

import { useActionState, useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { TOPIC_MAX, TOPIC_MIN } from "@/lib/research";
import { researchCompetitors, saveResearchIdea, type ResearchFormState } from "./research-actions";

const none: ResearchFormState = {};

/** Says what the campaign is about and starts a look. */
export function ResearchForm({ campaignId, topic, hasResults }: { campaignId: string; topic: string; hasResults: boolean }) {
  const [state, action, pending] = useActionState(researchCompetitors.bind(null, campaignId), none);
  return (
    <form action={action} className="space-y-3">
      <div>
        <label htmlFor="research-topic" className={ui.label}>What is this campaign about?</label>
        <input
          id="research-topic"
          name="topic"
          required
          minLength={TOPIC_MIN}
          maxLength={TOPIC_MAX}
          defaultValue={topic}
          className={ui.input}
          placeholder="For example: resume tips for people changing careers"
        />
        <p className="mt-1.5 text-sm text-muted">Describe the subject and who it is for, not your product&apos;s name. Amplivid searches for this.</p>
      </div>
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={hasResults ? ui.secondary : ui.primary}>
          {pending ? "Searching YouTube…" : hasResults ? "Look again" : "Find competitors"}
        </button>
        <p aria-live="polite" className="text-sm text-muted">{pending ? "This can take up to a minute." : (state.message ?? "")}</p>
      </div>
    </form>
  );
}

/** Copies one AI idea into the campaign's ideas. */
export function SaveIdea({ campaignId, index }: { campaignId: string; index: number }) {
  const [pending, start] = useTransition();
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        className={ui.secondary}
        disabled={pending || saved}
        onClick={() => {
          setProblem(null);
          start(async () => {
            const result = await saveResearchIdea(campaignId, index);
            if ("error" in result) setProblem(result.error);
            else setSaved(true);
          });
        }}
      >
        {saved ? "Saved to ideas" : pending ? "Saving…" : "Save to ideas"}
      </button>
      {problem ? <p role="alert" className="text-sm text-spectrum-red">{problem}</p> : null}
    </div>
  );
}
