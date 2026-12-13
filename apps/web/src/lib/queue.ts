/** Posting times: plain helpers shared by the server and the browser. */

/** Index matches the database's weekday: 0 is Sunday. */
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The order days are shown in: Monday first. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** The most posting times one account can have (the database enforces the same number). */
export const MAX_SLOTS_PER_ACCOUNT = 70;

export interface PostingSlot {
  id: string;
  connectionId: string;
  /** 0 is Sunday. */
  weekday: number;
  /** "HH:MM", 24-hour, in the workspace's time zone. */
  time: string;
}

/** "09:30" or "09:30:00" as "9:30 AM". */
export function formatSlotTime(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** One account's times as a week, Monday first, each day's times in order. Days without times are left out. */
export function slotsByDay(slots: readonly PostingSlot[]): { weekday: number; label: string; slots: PostingSlot[] }[] {
  return WEEK_ORDER.map((weekday) => ({
    weekday,
    label: WEEKDAYS[weekday]!,
    slots: slots.filter((s) => s.weekday === weekday).sort((a, b) => a.time.localeCompare(b.time)),
  })).filter((day) => day.slots.length > 0);
}

/** What to tell the person when the database refuses to queue a post or save a posting time. */
export function queueError(error: { code?: string; message?: string }): string {
  const message = error.message ?? "";
  if (message.includes("no_posting_times")) {
    return "None of the accounts you picked has posting times yet. Add some on the Queue page, or pick a date and time instead.";
  }
  if (message.includes("queue_full")) {
    return "Every posting time for the next year is taken. Add more posting times on the Queue page, or pick a date and time instead.";
  }
  if (message.includes("post_not_draft")) return "This post is already scheduled.";
  if (message.includes("post_not_found")) return "That post was not found.";
  if (message.includes("too_many_slots")) return `An account can have up to ${MAX_SLOTS_PER_ACCOUNT} posting times. Remove one first.`;
  if (message.includes("unknown_time_zone")) return "That time zone isn't one we recognise. Pick one from the list.";
  if (error.code === "23505") return "That posting time is already there.";
  return "Couldn't save that. Try again.";
}
