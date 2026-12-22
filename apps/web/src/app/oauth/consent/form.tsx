"use client";

import { useActionState } from "react";
import { ui } from "@/components/app/ui";
import { type ConsentState, decide } from "./actions";

const none: ConsentState = {};

export function ConsentForm({ authorizationId }: { authorizationId: string }) {
  const [state, action, pending] = useActionState(decide, none);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="authorization_id" value={authorizationId} />
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <button type="submit" name="decision" value="approve" disabled={pending} className={ui.primary}>
          {pending ? "One moment…" : "Allow"}
        </button>
        <button type="submit" name="decision" value="deny" disabled={pending} className={ui.secondary}>
          Don&apos;t allow
        </button>
      </div>
    </form>
  );
}
