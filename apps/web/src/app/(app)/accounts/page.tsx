import type { Metadata } from "next";
import { bareHandle } from "@/lib/local-time";
import { Suspense } from "react";
import { NETWORK_LABELS, isSocialNetwork } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { networkStatuses } from "@/lib/networks";
import { listClients } from "@/lib/clients-data";
import { listConnections } from "@/lib/posts";
import { AccountClientSelect, ClientManager } from "./clients";
import { DisconnectButton } from "./disconnect-button";

export const metadata: Metadata = { title: "Connected accounts" };

const ERRORS: Record<string, string> = {
  not_ready: "isn't switched on yet. We're waiting on its developer app approval.",
  state: "sign-in took too long or came from another tab. Try connecting again.",
  declined: "access wasn't granted, so nothing was connected.",
  no_accounts: "didn't return any account Amplivid can post to.",
  permission: "access was granted without the permissions Amplivid needs to post. Connect again and allow all of them.",
  failed: "couldn't be connected. Try again in a minute.",
  workspace: "couldn't be connected because your workspace didn't load. Try again.",
};

async function Accounts({ searchParams }: PageProps<"/accounts">) {
  const params = await searchParams;
  const { workspace } = await requireWorkspace();
  const [connections, clients] = await Promise.all([listConnections(workspace.id), listClients(workspace.id)]);
  const counts: Record<string, number> = {};
  for (const c of connections) if (c.clientId) counts[c.clientId] = (counts[c.clientId] ?? 0) + 1;
  const network = typeof params.network === "string" && isSocialNetwork(params.network) ? NETWORK_LABELS[params.network] : "That network";
  const error = typeof params.error === "string" ? ERRORS[params.error] ?? ERRORS.failed : null;
  const connected = typeof params.connected === "string" && isSocialNetwork(params.connected) ? NETWORK_LABELS[params.connected] : null;

  return (
    <div className="space-y-4">
      {error ? <p role="alert" className={ui.error}>{network} {error}</p> : null}
      {connected ? <p role="status" className={ui.note}>{connected} is connected. You can post to it now.</p> : null}
      {networkStatuses().map(({ network: id, label, availability }) => {
        const mine = connections.filter((c) => c.network === id);
        return (
          <section key={id} className={ui.card} aria-labelledby={`net-${id}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id={`net-${id}`} className={ui.h2}>{label}</h2>
              {availability === "ready" ? (
                <a href={`/api/connect/${id}`} className={mine.length ? ui.secondary : ui.primary}>
                  {mine.length ? "Connect another" : `Connect ${label}`}
                </a>
              ) : (
                <span className="text-sm text-muted">
                  {availability === "coming_soon" ? "Coming soon" : "Waiting on developer app approval"}
                </span>
              )}
            </div>
            {mine.length ? (
              <ul className="mt-4 divide-y divide-line">
                {mine.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span className="flex items-center gap-3">
                      {c.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- network CDN avatars, not worth optimizing
                        <img src={c.avatarUrl} alt="" width={36} height={36} className="size-9 rounded-full" />
                      ) : (
                        <span className="size-9 rounded-full bg-raised" aria-hidden />
                      )}
                      <span>
                        <span className="block font-semibold text-ink">{c.displayName || "Unnamed account"}</span>
                        {c.handle ? <span className="block text-sm text-muted">@{bareHandle(c.handle)}</span> : null}
                        {c.status === "needs_reconnect" ? (
                          <span className="block text-sm text-spectrum-yellow">Needs reconnecting. Use Connect to sign in again.</span>
                        ) : null}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-3">
                      {clients.length ? (
                        <AccountClientSelect
                          connectionId={c.id}
                          accountName={c.displayName || label}
                          clientId={clients.some((x) => x.id === c.clientId) ? c.clientId : null}
                          clients={clients}
                        />
                      ) : null}
                      <DisconnectButton connectionId={c.id} name={c.displayName || label} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      <ClientManager clients={clients} counts={counts} />
    </div>
  );
}

export default function AccountsPage(props: PageProps<"/accounts">) {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Connected accounts</h1>
      <p className="mb-6 text-muted">
        Connect the accounts you want Amplivid to post to. You sign in on each network&apos;s own page, and you can disconnect at any time.
      </p>
      <Suspense fallback={<p className="text-muted">Loading your accounts…</p>}>
        <Accounts {...props} />
      </Suspense>
    </>
  );
}
