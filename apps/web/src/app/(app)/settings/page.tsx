import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listConnections } from "@/lib/posts";
import { routes } from "@/lib/site";
import { createClient } from "@/lib/supabase/server";
import { DeleteAccountForm, NameForm } from "./forms";

export const metadata: Metadata = { title: "Settings" };

async function Loaded() {
  const { user, workspace } = await requireWorkspace();
  const supabase = await createClient();
  const [{ data: profile }, connections] = await Promise.all([
    supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
    listConnections(workspace.id),
  ]);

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
