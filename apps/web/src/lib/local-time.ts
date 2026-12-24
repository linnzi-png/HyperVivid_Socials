/**
 * A post's time as the person reading it should see it: in their own time zone.
 * The server does not know that zone (it runs in UTC), so this is called in the
 * browser. `timeZone` is only passed by tests.
 */
export function formatPostTime(iso: string, timeZone?: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
}

/** A handle without the "@" some networks already put in front of it. */
export function bareHandle(handle: string): string {
  return handle.trim().replace(/^@+/, "");
}
