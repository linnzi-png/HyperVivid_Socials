"use client";

import { useSearchParams } from "next/navigation";

/** Carries the page's `?next=` into a form, so signing in lands back where the person was headed. The server checks it. */
export function NextField() {
  const next = useSearchParams().get("next");
  return next ? <input type="hidden" name="next" value={next} /> : null;
}
