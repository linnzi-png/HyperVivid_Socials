"use client";

import { useActionState, useState } from "react";
import { ui } from "@/components/app/ui";
import { deleteAccount, type SettingsState, updateName } from "./actions";

const none: SettingsState = {};

export function NameForm({ displayName }: { displayName: string }) {
  const [state, action, pending] = useActionState(updateName, none);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="min-w-56 flex-1">
        <label htmlFor="displayName" className={ui.label}>Your name</label>
        <input id="displayName" name="displayName" defaultValue={displayName} maxLength={80} required className={ui.input} />
      </div>
      <button type="submit" disabled={pending} className={ui.secondary}>{pending ? "Saving…" : "Save"}</button>
      <p aria-live="polite" className="w-full text-sm text-muted">{state.error ?? state.message ?? ""}</p>
    </form>
  );
}

export function DeleteAccountForm() {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteAccount, none);

  if (!open) {
    return (
      <button type="button" className={ui.danger} onClick={() => setOpen(true)}>
        Delete account
      </button>
    );
  }
  return (
    <form action={action} className="space-y-3">
      <p className="text-sm">
        This deletes your Amplivid account, your posts, drafts and uploaded files, and disconnects every social account. Posts already
        published stay on the networks. This can&apos;t be undone.
      </p>
      <div>
        <label htmlFor="confirm" className={ui.label}>Type DELETE to confirm</label>
        <input id="confirm" name="confirm" autoComplete="off" required className={`${ui.input} max-w-xs`} />
      </div>
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending} className={ui.danger}>{pending ? "Deleting…" : "Delete my account"}</button>
        <button type="button" className="text-sm text-muted underline" onClick={() => setOpen(false)}>Keep my account</button>
      </div>
    </form>
  );
}
