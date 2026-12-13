import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NETWORK_LABELS } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listConnections } from "@/lib/posts";
import { slotsByDay } from "@/lib/queue";
import { getTimeZone, listSlots } from "@/lib/queue-data";
import { AddTimesForm, RemoveTimeButton, TimeZonePicker } from "./forms";

export const metadata: Metadata = { title: "Queue" };

async function Queue() {
  const { workspace } = await requireWorkspace();
  const [connections, slots, timeZone] = await Promise.all([
    listConnections(workspace.id),
    listSlots(workspace.id),
    getTimeZone(workspace.id),
  ]);

  if (connections.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to set its posting times.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className={ui.card} aria-labelledby="zone-heading">
        <h2 id="zone-heading" className={`${ui.h2} mb-3`}>Time zone</h2>
        <TimeZonePicker timeZone={timeZone} />
      </section>
      {connections.map((c) => {
        const mine = slots.filter((s) => s.connectionId === c.id);
        const days = slotsByDay(mine);
        return (
          <section key={c.id} className={ui.card} aria-labelledby={`queue-${c.id}`}>
            <h2 id={`queue-${c.id}`} className={ui.h2}>{c.displayName || NETWORK_LABELS[c.network]}</h2>
            <p className="mb-4 text-sm text-muted">{NETWORK_LABELS[c.network]}</p>
            {days.length ? (
              <dl className="mb-5 space-y-2">
                {days.map((day) => (
                  <div key={day.weekday} className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                    <dt className="w-28 text-sm font-semibold text-ink">{day.label}</dt>
                    <dd className="flex flex-wrap gap-2">
                      {day.slots.map((s) => (
                        <RemoveTimeButton key={s.id} slotId={s.id} day={day.label} time={s.time} />
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mb-5 text-sm text-muted">No posting times yet.</p>
            )}
            <AddTimesForm connectionId={c.id} needsTimeZone={timeZone === null} />
          </section>
        );
      })}
    </div>
  );
}

export default function QueuePage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Queue</h1>
      <p className="mb-6 text-muted">
        Set the times each account posts every week. When you choose &quot;Add to queue&quot; on a post, it takes the next open time, so you
        don&apos;t have to pick a date.
      </p>
      <Suspense fallback={<p className="text-muted">Loading your posting times…</p>}>
        <Queue />
      </Suspense>
    </>
  );
}
