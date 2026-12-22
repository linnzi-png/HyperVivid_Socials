"use client";

import { useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { CLIENT_NAME_MAX, type Client } from "@/lib/clients";
import { addClient, type ClientResult, removeClient, renameClient, setAccountClient } from "./actions";

/** Runs a client action and keeps its error, if any, for the form to show. */
function useClientAction() {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (action: () => Promise<ClientResult>, done?: () => void) =>
    start(async () => {
      const result = await action();
      setError(result.ok ? null : result.error);
      if (result.ok) done?.();
    });
  return { error, pending, run };
}

function ClientRow({ client, accountCount }: { client: Client; accountCount: number }) {
  const [mode, setMode] = useState<"view" | "rename" | "remove">("view");
  const [name, setName] = useState(client.name);
  const { error, pending, run } = useClientAction();

  return (
    <li className="py-3">
      {mode === "rename" ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameClient(client.id, name), () => setMode("view"));
          }}
        >
          <label className="sr-only" htmlFor={`rename-${client.id}`}>New name for {client.name}</label>
          <input id={`rename-${client.id}`} className={`${ui.input} max-w-xs`} value={name} maxLength={CLIENT_NAME_MAX} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className={ui.secondary} disabled={pending}>{pending ? "Saving…" : "Save"}</button>
          <button type="button" className="text-sm text-muted underline" onClick={() => { setName(client.name); setMode("view"); }}>Cancel</button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            <span className="block font-semibold text-ink">{client.name}</span>
            <span className="block text-sm text-muted">
              {accountCount === 0 ? "No accounts yet" : accountCount === 1 ? "1 account" : `${accountCount} accounts`}
            </span>
          </span>
          {mode === "remove" ? (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              <span>Remove {client.name}? Its accounts stay connected.</span>
              <button type="button" className={ui.danger} disabled={pending} onClick={() => run(() => removeClient(client.id))}>
                {pending ? "Removing…" : "Yes, remove"}
              </button>
              <button type="button" className="text-muted underline" onClick={() => setMode("view")}>Keep it</button>
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <button type="button" className={ui.secondary} onClick={() => setMode("rename")}>Rename</button>
              <button type="button" className={ui.danger} onClick={() => setMode("remove")}>Remove</button>
            </span>
          )}
        </div>
      )}
      {error ? <p role="alert" className="mt-2 text-sm text-spectrum-red">{error}</p> : null}
    </li>
  );
}

/** The list of clients with a form to add one. */
export function ClientManager({ clients, counts }: { clients: Client[]; counts: Record<string, number> }) {
  const [name, setName] = useState("");
  const { error, pending, run } = useClientAction();

  return (
    <section className={ui.card} aria-labelledby="clients-heading">
      <h2 id="clients-heading" className={ui.h2}>Clients</h2>
      <p className="mt-1 text-sm text-muted">
        For agencies: add a client, then choose which accounts are theirs. A post goes to one client&apos;s accounts at a time, so one
        client&apos;s post can&apos;t land on another client&apos;s account.
      </p>
      {clients.length ? (
        <ul className="mt-3 divide-y divide-line">
          {clients.map((c) => <ClientRow key={c.id} client={c} accountCount={counts[c.id] ?? 0} />)}
        </ul>
      ) : null}
      <form
        className="mt-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => addClient(name), () => setName(""));
        }}
      >
        <div>
          <label className={ui.label} htmlFor="new-client">New client</label>
          <input id="new-client" className={`${ui.input} max-w-xs`} value={name} maxLength={CLIENT_NAME_MAX} placeholder="Client name" onChange={(e) => setName(e.target.value)} />
        </div>
        <button type="submit" className={ui.secondary} disabled={pending || !name.trim()}>{pending ? "Adding…" : "Add client"}</button>
      </form>
      {error ? <p role="alert" className="mt-2 text-sm text-spectrum-red">{error}</p> : null}
    </section>
  );
}

/** Chooses the client one connected account is kept under. Saves as soon as it changes. */
export function AccountClientSelect({ connectionId, accountName, clientId, clients }: { connectionId: string; accountName: string; clientId: string | null; clients: Client[] }) {
  const { error, pending, run } = useClientAction();
  const id = `client-of-${connectionId}`;
  return (
    <span className="flex flex-col items-start gap-1 text-sm">
      <span className="flex items-center gap-2">
        <label htmlFor={id} className="text-muted">Client<span className="sr-only"> for {accountName}</span></label>
        <select
          id={id}
          className="min-h-10 rounded-xl border border-line-strong bg-sunken px-2 text-ink"
          value={clientId ?? ""}
          disabled={pending}
          onChange={(e) => run(() => setAccountClient(connectionId, e.target.value || null))}
        >
          <option value="">None</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </span>
      {error ? <span role="alert" className="text-spectrum-red">{error}</span> : null}
    </span>
  );
}
