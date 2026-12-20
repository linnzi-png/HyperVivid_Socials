import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NETWORK_LABELS, type SocialNetwork } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { BOOST_DAILY_PER_RULE, BOOST_WINDOW_DAYS, METRIC_LABELS, describeRule, type BoostActionView } from "@/lib/boost";
import { boostSupport, loadBoosts } from "@/lib/boost-data";
import { createClient } from "@/lib/supabase/server";
import { AnswerButtons, CheckNowButton, RuleForm, RuleSwitch } from "./forms";

export const metadata: Metadata = { title: "Boost" };

const STATUS_LABELS: Record<BoostActionView["status"], string> = {
  waiting: "Waiting for your OK",
  approved: "About to be done",
  working: "Being done now",
  done: "Done",
  failed: "Didn't work",
  skipped: "Skipped",
};

function ActionRow({ action, accountName }: { action: BoostActionView; accountName: string }) {
  const what = action.action === "reply_link" ? "Comment with your link" : "Post it again";
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3 first:border-t-0 first:pt-0">
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">
          {action.postUrl ? (
            <a href={action.postUrl} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-cyan">
              {action.postTitle || "Untitled post"}
            </a>
          ) : (
            action.postTitle || "Untitled post"
          )}
        </p>
        <p className="text-sm text-muted">
          {accountName} · reached {action.metricValue.toLocaleString("en-US")} {METRIC_LABELS[action.metric]} · {what} · {STATUS_LABELS[action.status]}
        </p>
        {action.status === "done" && action.resultUrl ? (
          <p className="mt-1 text-sm">
            <a href={action.resultUrl} target="_blank" rel="noreferrer" className="text-cyan underline underline-offset-4">See the comment</a>
          </p>
        ) : null}
        {action.status === "done" && action.newPostId ? (
          <p className="mt-1 text-sm">
            <Link href="/posts" className="text-cyan underline underline-offset-4">See the new post in Posts</Link>
          </p>
        ) : null}
        {action.error ? <p className="mt-1 text-sm text-body">{action.error}</p> : null}
      </div>
      {action.status === "waiting" || action.status === "failed" ? <AnswerButtons actionId={action.id} status={action.status} /> : null}
    </li>
  );
}

async function Boost() {
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const [{ rules, actions }, connections] = await Promise.all([
    loadBoosts(workspace.id),
    supabase.from("social_connections").select("id, network, display_name, scopes").eq("workspace_id", workspace.id).order("network").order("display_name"),
  ]);
  if (connections.error) throw new Error(`Could not load connected accounts: ${connections.error.message}`);
  const accounts = (connections.data ?? []).map((c) => {
    const network = c.network as SocialNetwork;
    return {
      id: c.id as string,
      network,
      name: (c.display_name as string) || NETWORK_LABELS[network],
      label: NETWORK_LABELS[network],
      ...boostSupport(network, (c.scopes as string[] | null) ?? []),
    };
  });
  const usable = accounts.filter((a) => a.stats);
  const nameOf = new Map(accounts.map((a) => [a.id, `${a.name} (${a.label})`]));

  if (accounts.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to set a rule for it.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }

  const waiting = actions.filter((a) => a.status === "waiting");
  const rest = actions.filter((a) => a.status !== "waiting").slice(0, 20);

  return (
    <div className="space-y-4">
      {waiting.length > 0 ? (
        <section className={ui.card} aria-labelledby="waiting-heading">
          <h2 id="waiting-heading" className={`${ui.h2} mb-3`}>Waiting for your OK</h2>
          <ul>
            {waiting.map((a) => <ActionRow key={a.id} action={a} accountName={nameOf.get(a.connectionId) ?? "Account"} />)}
          </ul>
        </section>
      ) : null}

      <section className={ui.card} aria-labelledby="rules-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="rules-heading" className={ui.h2}>Your rules</h2>
          {rules.length > 0 ? <CheckNowButton /> : null}
        </div>
        {rules.length === 0 ? (
          <p className="text-sm text-muted">No rules yet. Add one below.</p>
        ) : (
          <ul className="space-y-3">
            {rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink">{nameOf.get(r.connectionId) ?? "Account"}</p>
                  <p className="text-sm text-body">{describeRule(r)}</p>
                  {r.action === "reply_link" ? (
                    <p className="mt-1 break-words text-sm text-muted">Comment: {[r.message, r.link].filter(Boolean).join(" ")}</p>
                  ) : null}
                </div>
                <RuleSwitch ruleId={r.id} enabled={r.enabled} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={ui.card} aria-labelledby="add-heading">
        <h2 id="add-heading" className={`${ui.h2} mb-3`}>Add a rule</h2>
        {usable.length === 0 ? (
          <p className="text-sm text-muted">
            Amplivid can read post numbers on TikTok and YouTube so far. Connect one of those on the{" "}
            <Link href="/accounts" className="text-cyan underline underline-offset-4">Accounts page</Link> to add a rule.
          </p>
        ) : (
          <RuleForm accounts={usable.map(({ id, name, label, comment }) => ({ id, name, label, comment }))} />
        )}
      </section>

      {rest.length > 0 ? (
        <section className={ui.card} aria-labelledby="history-heading">
          <h2 id="history-heading" className={`${ui.h2} mb-3`}>What your rules did</h2>
          <ul>
            {rest.map((a) => <ActionRow key={a.id} action={a} accountName={nameOf.get(a.connectionId) ?? "Account"} />)}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export default function BoostPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Boost</h1>
      <p className="mb-6 text-muted">
        Get more out of the posts that are working. When a post reaches the number of likes or comments you set, Amplivid can comment under
        it with your link, or post it again. A rule looks at posts from the last {BOOST_WINDOW_DAYS} days and acts on at most{" "}
        {BOOST_DAILY_PER_RULE} posts a day.
      </p>
      <Suspense fallback={<p className="text-muted">Loading your rules…</p>}>
        <Boost />
      </Suspense>
    </>
  );
}
