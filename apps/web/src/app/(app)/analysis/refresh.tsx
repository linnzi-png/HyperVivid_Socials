"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { refreshStats, type RefreshResult } from "./actions";

function message(result: RefreshResult): string | null {
  if (!result.ok) return result.error;
  if (result.failed > 0) return "Some accounts couldn't be read. See the note on each one below.";
  if (result.updated === 0 && result.waiting > 0) return "These numbers are less than 10 minutes old. Try again a little later.";
  return null;
}

/** Reads fresh numbers when pressed, and once by itself when the saved ones are old or missing. */
export function RefreshNumbers({ auto }: { auto: boolean }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const ran = useRef(false);

  const run = (quiet: boolean) =>
    start(async () => {
      const result = await refreshStats();
      const text = message(result);
      // An automatic read that had nothing to do says nothing.
      setNote(quiet && result.ok && result.failed === 0 ? null : text);
    });

  useEffect(() => {
    if (!auto || ran.current) return;
    ran.current = true;
    run(true);
    // Runs once per visit: `auto` only says whether the first render found old numbers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={ui.secondary} disabled={pending} onClick={() => run(false)}>
        {pending ? "Reading the latest numbers…" : "Update numbers"}
      </button>
      <p aria-live="polite" className="text-sm text-muted">{pending ? "" : note}</p>
    </div>
  );
}
