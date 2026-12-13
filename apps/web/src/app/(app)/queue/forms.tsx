"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { formatSlotTime, WEEK_ORDER, WEEKDAYS } from "@/lib/queue";
import { addPostingTimes, removePostingTime, setTimeZone } from "./actions";

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// The browser's own zone and zone list don't exist on the server, so they are
// read as an external store: empty while the server renders, real after.
const never = () => () => {};
let zoneList: string[] | undefined;
const allZones = () => (zoneList ??= ["UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")]);
const noZones: string[] = [];

export function TimeZonePicker({ timeZone }: { timeZone: string | null }) {
  const zones = useSyncExternalStore(never, allZones, () => noZones);
  const detected = useSyncExternalStore(never, browserZone, () => null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const shown = timeZone ?? detected ?? "";
  const options = shown && !zones.includes(shown) ? [shown, ...zones] : zones;

  return (
    <div>
      <label htmlFor="time-zone" className={ui.label}>Posting times are in</label>
      <select
        id="time-zone"
        className={`${ui.input} max-w-sm`}
        value={shown}
        disabled={pending || options.length === 0}
        onChange={(e) => {
          const next = e.target.value;
          setError(null);
          start(async () => {
            const result = await setTimeZone(next);
            if (!result.ok) setError(result.error);
          });
        }}
      >
        {options.map((z) => (
          <option key={z} value={z}>{z.replaceAll("_", " ")}</option>
        ))}
      </select>
      <p className="mt-2 text-sm text-muted" aria-live="polite">
        {error ??
          (timeZone
            ? "Changing this moves your posting times. Posts already in the queue keep the time they were given."
            : "This is your device's time zone. It is saved with your first posting time.")}
      </p>
    </div>
  );
}

export function AddTimesForm({ connectionId, needsTimeZone }: { connectionId: string; needsTimeZone: boolean }) {
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [time, setTime] = useState("09:00");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const result = await addPostingTimes({ connectionId, weekdays, time, timeZone: needsTimeZone ? browserZone() : undefined });
          if (!result.ok) setError(result.error);
        });
      }}
    >
      <fieldset>
        <legend className={ui.label}>Add a posting time on</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {WEEK_ORDER.map((d) => (
            <label key={d} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={weekdays.includes(d)}
                onChange={(e) => setWeekdays((w) => (e.target.checked ? [...w, d] : w.filter((x) => x !== d)))}
              />
              {WEEKDAYS[d]!.slice(0, 3)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={`time-${connectionId}`} className={ui.label}>At</label>
          <input
            id={`time-${connectionId}`}
            type="time"
            required
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className={`${ui.input} w-36`}
          />
        </div>
        <button type="submit" disabled={pending || weekdays.length === 0 || !time} className={ui.secondary}>
          {pending ? "Adding…" : "Add posting time"}
        </button>
      </div>
      {error ? <p role="alert" className={ui.error}>{error}</p> : null}
    </form>
  );
}

export function RemoveTimeButton({ slotId, day, time }: { slotId: string; day: string; time: string }) {
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  const label = formatSlotTime(time);
  return (
    <button
      type="button"
      disabled={pending}
      aria-label={`Remove ${day} ${label}`}
      title={failed ? "Couldn't remove it. Try again." : "Remove this posting time"}
      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line-strong px-2.5 text-sm text-ink hover:bg-raised disabled:opacity-50"
      onClick={() =>
        start(async () => {
          const result = await removePostingTime(slotId);
          setFailed(!result.ok);
        })
      }
    >
      {label}
      <span aria-hidden className="text-muted">×</span>
    </button>
  );
}
