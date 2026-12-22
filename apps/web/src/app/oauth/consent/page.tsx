import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Lockup } from "@/components/brand-mark";
import { ui } from "@/components/app/ui";
import { getUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { ConsentForm } from "./form";

export const metadata: Metadata = { title: "Connect an AI app", robots: { index: false } };

/** The site a web address belongs to, for showing where the person will be sent. */
function hostOf(address: string): string {
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:" ? url.host : address;
  } catch {
    return address;
  }
}

function Problem({ children }: { children: string }) {
  return (
    <>
      <p role="alert" className={`${ui.error} mb-4`}>{children}</p>
      <Link href="/home" className="text-cyan underline">Back to Amplivid</Link>
    </>
  );
}

/**
 * Where Supabase Auth sends someone when an AI app (Claude, ChatGPT) asks to
 * use their Amplivid account. They must be signed in, and nothing is shared
 * until they press Allow.
 */
async function Request({ searchParams }: PageProps<"/oauth/consent">) {
  const params = await searchParams;
  const authorizationId = typeof params.authorization_id === "string" ? params.authorization_id : "";
  if (!authorizationId || authorizationId.length > 200) {
    return <Problem>This page opens from an AI app that wants to connect to Amplivid. Start again from that app.</Problem>;
  }
  const user = await getUser();
  if (!user) {
    redirect(`/sign-in?next=${encodeURIComponent(`/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`)}`);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error || !data) {
    return <Problem>This request has expired or was already answered. Start again from your AI app.</Problem>;
  }
  // Supabase skips the question for an app that already has this person's approval.
  if (!("authorization_id" in data)) redirect(data.redirect_url);

  const name = data.client.name?.trim() || "An app";
  return (
    <>
      <p className="mb-4">
        <strong className="text-ink">{name}</strong> wants to use your Amplivid account
        {user.email ? <> ({user.email})</> : null}.
      </p>
      <div className={`${ui.card} mb-4 space-y-3 text-sm`}>
        <div>
          <p className="font-semibold text-ink">It will be able to</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>See your connected accounts and your posts</li>
            <li>Save drafts, and schedule or publish posts to your accounts when you ask it to</li>
          </ul>
        </div>
        <p>It never sees your password or your sign-ins to the social networks.</p>
      </div>
      <p className={`${ui.note} mb-4`}>
        After you choose, you go back to <strong className="break-all">{hostOf(data.redirect_uri)}</strong>. An app you
        allow acts as you in Amplivid, so only allow this if you just started connecting Amplivid in an app you trust.
      </p>
      <ConsentForm authorizationId={data.authorization_id} />
      <p className="mt-4 text-sm text-muted">You can remove this access at any time in Amplivid under Settings.</p>
    </>
  );
}

export default function ConsentPage(props: PageProps<"/oauth/consent">) {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <Link href="/" aria-label="Amplivid home" className="mb-8 inline-block">
          <Lockup size={28} />
        </Link>
        <h1 className={`${ui.h1} mb-6`}>Connect an AI app</h1>
        <Suspense fallback={<p className="text-muted">Loading…</p>}>
          <Request {...props} />
        </Suspense>
      </div>
    </main>
  );
}
