import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { mcpUrl } from "@/lib/mcp/resource";
import { listConnections } from "@/lib/posts";
import { routes, site } from "@/lib/site";
import { createClient } from "@/lib/supabase/server";
import { ConnectorAddress, DeleteAccountForm, NameForm, RevokeAiAppForm } from "./forms";

export const metadata: Metadata = { title: "Settings" };

async function Loaded() {
  const { user, workspace } = await requireWorkspace();
  const supabase = await createClient();
  const [{ data: profile }, connections, grants] = await Promise.all([
    supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
    listConnections(workspace.id),
    // Which AI apps this person has allowed. An error here only hides the list.
    supabase.auth.oauth.listGrants(),
  ]);
  const aiApps = grants.error ? [] : (grants.data ?? []);

  return (
    <div className="space-y-6">
      <section className={ui.card} aria-labelledby="settings-profile">
        <h2 id="settings-profile" className={`${ui.h2} mb-4`}>Profile</h2>
        <NameForm displayName={profile?.display_name ?? ""} />
        <p className="mt-2 text-sm text-muted">Signed in as {user.email ?? "your account"}.</p>
      </section>

      <section className={ui.card} aria-labelledby="settings-connected">
        <h2 id="settings-connected" className={`${ui.h2} mb-2`}>Connected accounts</h2>
        <p className="mb-4 text-sm">
          {connections.length === 0
            ? "No social accounts are connected."
            : `${connections.length} social account${connections.length === 1 ? " is" : "s are"} connected.`}{" "}
          Connect a new one or disconnect one at any time.
        </p>
        <Link href="/accounts" className={ui.secondary}>Manage connected accounts</Link>
      </section>

      <section className={ui.card} aria-labelledby="settings-ai">
        <h2 id="settings-ai" className={`${ui.h2} mb-2`}>Post from Claude or ChatGPT</h2>
        <p className="mb-3 text-sm">
          Add Amplivid to your AI app as a custom connector, then ask it to draft, schedule or publish a post. In the app&apos;s
          connector settings, add a custom connector with this address and sign in to Amplivid when it asks:
        </p>
        <ConnectorAddress address={mcpUrl(site.url)} />
        <p className="mt-3 text-sm text-muted">
          Posts for TikTok, YouTube and Instagram need a video or image, so the app saves those as drafts for you to finish here.
        </p>
        {aiApps.length > 0 ? (
          <>
            <h3 className="mb-2 mt-5 text-sm font-semibold text-ink">Apps you have allowed</h3>
            <ul className="space-y-2 text-sm">
              {aiApps.map((grant) => (
                <li key={grant.client.id} className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {grant.client.name || "An app"}{" "}
                    <span className="text-muted">since {new Date(grant.granted_at).toLocaleDateString("en-US", { dateStyle: "medium" })}</span>
                  </span>
                  <RevokeAiAppForm clientId={grant.client.id} name={grant.client.name || "this app"} />
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section className={ui.card} aria-labelledby="settings-account">
        <h2 id="settings-account" className={`${ui.h2} mb-2`}>Account</h2>
        <p className="mb-4 text-sm">
          Deleting your account removes your data from Amplivid.{" "}
          <Link href={routes.dataDeletion} className="text-cyan underline">What gets deleted, and when</Link>
        </p>
        <DeleteAccountForm />
      </section>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-6`}>Settings</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Loaded />
      </Suspense>
    </>
  );
}
