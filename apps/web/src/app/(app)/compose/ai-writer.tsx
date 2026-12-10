"use client";

import { useState, useTransition } from "react";
import type { SocialNetwork } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { TONES, TONE_LABELS, type Tone } from "@/lib/ai/captions";
import { suggestCaptions } from "./ai-actions";

/** Asks Claude for caption options and hands the picked one back to the composer. */
export function AiWriter({
  networks,
  draft,
  onPick,
}: {
  networks: SocialNetwork[];
  draft: string;
  onPick: (caption: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [tone, setTone] = useState<Tone>("friendly");
  const [options, setOptions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function generate() {
    setError(null);
    start(async () => {
      try {
        const result = await suggestCaptions({ brief, tone, networks, draft: draft.trim() || undefined });
        if (result.ok) setOptions(result.options);
        else setError(result.error);
      } catch {
        setError("Couldn't reach the AI writer. Check your connection and try again.");
      }
    });
  }

  if (!open) {
    return (
      <button type="button" className={`${ui.secondary} mt-3`} onClick={() => setOpen(true)}>
        Write with AI
      </button>
    );
  }

  return (
    <div className="mt-3 space-y-3 rounded-2xl border border-line bg-raised/40 p-4">
      <div>
        <label htmlFor="ai-brief" className={ui.label}>What is this post about?</label>
        <textarea
          id="ai-brief"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          rows={3}
          maxLength={1000}
          className={ui.input}
          placeholder="For example: behind the scenes of my new mural, finished after three weeks"
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="ai-tone" className={ui.label}>Tone</label>
          <select id="ai-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={ui.input}>
            {TONES.map((t) => (
              <option key={t} value={t}>{TONE_LABELS[t]}</option>
            ))}
          </select>
        </div>
        <button type="button" className={ui.primary} disabled={pending || brief.trim().length < 3} onClick={generate}>
          {pending ? "Writing…" : options.length ? "Write new options" : draft.trim() ? "Improve my caption" : "Write captions"}
        </button>
        <button type="button" className={ui.secondary} onClick={() => setOpen(false)}>Close</button>
      </div>
      <div aria-live="polite" className="space-y-3">
        {error ? <p role="alert" className={ui.error}>{error}</p> : null}
        {options.map((option, i) => (
          <div key={option} className={ui.card}>
            <p className="mb-3 whitespace-pre-wrap text-sm text-ink">{option}</p>
            <button type="button" className={ui.secondary} onClick={() => onPick(option)}>
              Use option {i + 1}
            </button>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted">AI drafts can get things wrong. Read the caption before you post it.</p>
    </div>
  );
}
