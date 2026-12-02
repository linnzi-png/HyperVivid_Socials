"use client";

import { useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { disconnectAccount } from "./actions";

export function DisconnectButton({ connectionId, name }: { connectionId: string; name: string }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  if (!confirming) {
    return (
      <button type="button" className={ui.danger} onClick={() => setConfirming(true)}>
        Disconnect
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span>Disconnect {name}? Scheduled posts to it won&apos;t go out.</span>
      <button
        type="button"
        className={ui.danger}
        disabled={pending}
        onClick={() => start(async () => void (await disconnectAccount(connectionId)))}
      >
        {pending ? "Disconnecting…" : "Yes, disconnect"}
      </button>
      <button type="button" className="text-muted underline" onClick={() => setConfirming(false)}>
        Keep it
      </button>
    </span>
  );
}
