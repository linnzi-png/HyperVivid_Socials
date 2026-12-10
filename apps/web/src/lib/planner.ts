/**
 * Calendar and goal maths for the Growth Planner. Everything here works in the
 * local time zone of whoever runs it (the creator's browser), with weeks that
 * start on Monday.
 */

/** A calendar day as YYYY-MM-DD in local time. Sorts and compares as text. */
export function dayKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Local midnight at the start of the given day, moved by whole days. */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Local midnight on the Monday of the week the date falls in. */
export function startOfWeek(date: Date): Date {
  const sinceMonday = (date.getDay() + 6) % 7;
  return addDays(date, -sinceMonday);
}

/** The weeks (Monday to Sunday) that cover a month, including the days that spill in from its neighbours. */
export function monthGrid(year: number, month: number): Date[][] {
  const first = startOfWeek(new Date(year, month, 1));
  const lastDay = new Date(year, month + 1, 0);
  const weeks: Date[][] = [];
  for (let start = first; start <= lastDay; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  return weeks;
}

/**
 * How many things happened in each of the last `weeks` weeks, oldest first.
 * The last entry is the week `now` is in.
 */
export function weeklyCounts(times: readonly Date[], now: Date, weeks: number): number[] {
  const thisWeek = startOfWeek(now);
  const starts = Array.from({ length: weeks }, (_, i) => dayKey(addDays(thisWeek, -7 * (weeks - 1 - i))));
  const index = new Map(starts.map((key, i) => [key, i]));
  const counts = new Array<number>(weeks).fill(0);
  for (const time of times) {
    const i = index.get(dayKey(startOfWeek(time)));
    if (i !== undefined) counts[i]! += 1;
  }
  return counts;
}

/**
 * Weeks in a row that met the goal. The current week counts once it has met
 * the goal, and never breaks the streak while it is still under way.
 */
export function goalStreak(counts: readonly number[], goal: number): number {
  if (counts.length === 0 || goal < 1) return 0;
  let streak = counts[counts.length - 1]! >= goal ? 1 : 0;
  for (let i = counts.length - 2; i >= 0 && counts[i]! >= goal; i--) streak += 1;
  return streak;
}

/** Whether a campaign that runs from `startsOn` to `endsOn` (YYYY-MM-DD, inclusive) covers the day. */
export function coversDay(campaign: { startsOn: string; endsOn: string }, day: string): boolean {
  return campaign.startsOn <= day && day <= campaign.endsOn;
}

/** Where a campaign stands today. */
export function campaignPhase(campaign: { startsOn: string; endsOn: string }, today: string): "upcoming" | "running" | "finished" {
  if (today < campaign.startsOn) return "upcoming";
  return today > campaign.endsOn ? "finished" : "running";
}

/** One state for a whole post, from the post's own status and the status of each account it goes to. */
export function postState(status: string, targets: readonly string[]): "draft" | "scheduled" | "published" | "failed" | "cancelled" {
  if (status === "cancelled") return "cancelled";
  if (status === "draft") return "draft";
  if (targets.some((t) => t === "published")) return "published";
  if (targets.length > 0 && targets.every((t) => t === "failed" || t === "cancelled")) return "failed";
  return "scheduled";
}

/** Colours a campaign can take on the calendar, from the Amplivid spectrum. */
export const CAMPAIGN_COLORS = [
  { value: "#5b3dff", name: "Indigo" },
  { value: "#00a8ff", name: "Cyan" },
  { value: "#00e676", name: "Green" },
  { value: "#ffd600", name: "Yellow" },
  { value: "#ff6d00", name: "Orange" },
  { value: "#ff1744", name: "Red" },
  { value: "#c026d3", name: "Magenta" },
] as const;

export const DEFAULT_CAMPAIGN_COLOR = CAMPAIGN_COLORS[0].value;
