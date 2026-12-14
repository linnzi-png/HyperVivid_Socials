import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NETWORK_LABELS } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listConnections } from "@/lib/posts";
import { formatCount, formatRate, mostViewed, summarizeAccount, syncIsStale, type AccountStat, type PostStat } from "@/lib/stats";
import { loadStats, statsReady } from "@/lib/stats-data";
import { RefreshNumbers } from "./refresh";

export const metadata: Metadata = { title: "Analysis" };

const TOP_POSTS = 10;
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const moment = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-sunken px-4 py-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-display text-2xl font-semibold text-ink">{value}</dd>
    </div>
  );
}

function Account({ name, network, posts, stat }: { name: string; network: string; posts: PostStat[]; stat: AccountStat | undefined }) {
  const summary = summarizeAccount(posts);
  const top = mostViewed(posts).slice(0, TOP_POSTS);
  return (
    <>
      <h2 className={ui.h2}>{name}</h2>
      <p className="mb-4 text-sm text-muted">
        {network}
        {stat?.syncedAt ? ` · numbers from ${moment.format(new Date(stat.syncedAt))}` : ""}
      </p>
      {stat?.error ? <p className={`${ui.error} mb-4`} role="alert">{stat.error}</p> : null}
      {!stat?.syncedAt ? (
        stat?.error ? null : <p className="text-sm text-muted">No numbers yet. Choose &quot;Update numbers&quot; above.</p>
      ) : posts.length === 0 ? (
        <>
          <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile label="Followers" value={formatCount(stat.followers)} />
          </dl>
          <p className="text-sm text-muted">{network} lists no public posts on this account yet.</p>
        </>
      ) : (
        <>
          <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile label="Followers" value={formatCount(stat.followers)} />
            <Tile label="Views" value={formatCount(summary.views)} />
            <Tile label="Views per post" value={formatCount(summary.averageViews)} />
            <Tile label="Engagement" value={formatRate(summary.engagementRate)} />
          </dl>
          <p className="mb-4 text-sm text-muted">
            Across your {summary.posts === 1 ? "one post" : `${summary.posts} newest posts`}: {formatCount(summary.likes)} likes, {formatCount(summary.comments)}{" "}
            comments, {formatCount(summary.shares)} shares. Engagement is likes, comments and shares for every 100 views.
          </p>
          {summary.best && summary.bestVsRest !== null && summary.bestVsRest >= 1.5 ? (
            <p className={`${ui.note} mb-4`}>
              Your best post, &quot;{summary.best.title ?? "Untitled"}&quot;, got {formatCount(summary.best.views)} views. That is{" "}
              {Math.round(summary.bestVsRest * 10) / 10} times what your other posts usually get, so it is the one to learn from.
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <caption className="mb-2 text-left font-semibold text-ink">Most viewed</caption>
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-semibold">Post</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Posted</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Views</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Likes</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Comments</th>
                  <th scope="col" className="py-2 pl-3 text-right font-semibold">Shares</th>
                </tr>
              </thead>
              <tbody>
                {top.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <th scope="row" className="max-w-64 truncate py-2 pr-3 font-normal text-ink">
                      {p.url ? (
                        <a href={p.url} target="_blank" rel="noopener noreferrer" className="underline decoration-line-strong underline-offset-2 hover:text-cyan">
                          {p.title ?? "Untitled"}
                        </a>
                      ) : (
                        (p.title ?? "Untitled")
                      )}
                    </th>
                    <td className="whitespace-nowrap px-3 py-2 text-body">{p.publishedAt ? day.format(new Date(p.publishedAt)) : "–"}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-ink">{formatCount(p.views)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-body">{formatCount(p.likes)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-body">{formatCount(p.comments)}</td>
                    <td className="py-2 pl-3 text-right tabular-nums text-body">{formatCount(p.shares)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

async function Analysis() {
  const { workspace } = await requireWorkspace();
  const [connections, stats] = await Promise.all([listConnections(workspace.id), loadStats(workspace.id)]);

  if (connections.length === 0) {
    return (
      <div className={ui.card}>
        <p className="mb-4">Connect a social account first, then come back to see how its posts are doing.</p>
        <Link href="/accounts" className={ui.primary}>Connect an account</Link>
      </div>
    );
  }

  const readable = connections.filter((c) => statsReady(c.network));
  const others = connections.filter((c) => !statsReady(c.network));
  const now = new Date();
  const auto = readable.some((c) => c.status === "active" && syncIsStale(stats.accounts.get(c.id), now));

  return (
    <div className="space-y-4">
      {readable.length > 0 ? <RefreshNumbers auto={auto} /> : null}
      {readable.map((c) => (
        <section key={c.id} className={ui.card}>
          {c.status !== "active" ? (
            <p className={`${ui.error} mb-4`} role="alert">
              This account needs reconnecting before its numbers can be read. <Link href="/accounts" className="underline">Go to Accounts</Link>
            </p>
          ) : null}
          <Account
            name={c.displayName || NETWORK_LABELS[c.network]}
            network={NETWORK_LABELS[c.network]}
            posts={stats.posts.filter((p) => p.connectionId === c.id)}
            stat={stats.accounts.get(c.id)}
          />
        </section>
      ))}
      {others.length > 0 ? (
        <section className={ui.card} aria-labelledby="not-yet">
          <h2 id="not-yet" className={`${ui.h2} mb-2`}>Not available yet</h2>
          <p className="mb-3 text-sm text-muted">
            Amplivid can read numbers from TikTok and YouTube today. These networks only share numbers with apps they have approved for it, and
            Amplivid doesn&apos;t have that approval yet:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-body">
            {others.map((c) => (
              <li key={c.id}>
                {c.displayName || NETWORK_LABELS[c.network]} ({NETWORK_LABELS[c.network]})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export default function AnalysisPage() {
  return (
    <>
      <h1 className={`${ui.h1} mb-2`}>Analysis</h1>
      <p className="mb-6 text-muted">
        How the newest posts on each connected account are doing, including posts you didn&apos;t make in Amplivid. TikTok only shares numbers for
        public videos.
      </p>
      <Suspense fallback={<p className="text-muted">Loading your numbers…</p>}>
        <Analysis />
      </Suspense>
    </>
  );
}
