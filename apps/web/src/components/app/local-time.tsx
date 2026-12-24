"use client";

import { useSyncExternalStore } from "react";
import { formatPostTime } from "@/lib/local-time";

const subscribe = () => () => {};

/**
 * Shows a time in the reader's own time zone. The server runs in UTC and would
 * print the wrong hour, so the text is filled in once the page is in the browser.
 */
export function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(subscribe, () => formatPostTime(iso), () => "");
  return <time dateTime={iso}>{text || "\u00a0"}</time>;
}
