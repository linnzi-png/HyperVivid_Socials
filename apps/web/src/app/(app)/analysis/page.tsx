import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NETWORK_LABELS } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listConnections } from "@/lib/posts";
import { getTimeZone } from "@/lib/queue-data";
import {
  formatCount,
  formatRate,
  mostViewed,
  newestComments,
  summarizeAccount,
  syncIsStale,
  type AccountStat,
  type CommentStat,
  type PostStat,
} from "@/lib/stats";
import { loadStats, statsReady } from "@/lib/stats-data";
import { RefreshNumbers } from "./refresh";

export const metadata: Metadata = { title: "Analysis" };

const TOP_POSTS = 10;
const SHOWN_COMMENTS = 5;

interface Formats {
  day: Intl.DateTimeFormat;
  moment: Intl.DateTimeFormat;
}

/** Dates in the creator's own time zone; UTC until they have set one. */
function formats(timeZone: string | null): Formats {
  const zone = timeZone ?? "UTC";
  return {
    day: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zone }),
    moment: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" }),
  };
}

/** TikTok and YouTube posts can have no caption or title at all. */
const NO_TITLE = "No caption";

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-sunken px-4 py-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-display text-2xl font-semibold text-ink">{value}</dd>
    </div>
  );
}

function Comments({
  network,
  access,
  comments,
  stat,
  day,
}: {
  network: string;
  access: "yes" | "reconnect";
  comments: CommentStat[];
  stat: AccountStat | undefined;
  day: Intl.DateTimeFormat;
}) {
  const heading = <h3 className="mb-2 mt-6 font-semibold text-ink">What people are saying</h3>;
  if (access === "reconnect") {
    return (
      <>
        {heading}
        <p className={ui.note}>
          To read your comments, {network} asks you to give Amplivid one more permission. Open{" "}
          <Link href="/accounts" className="underline">Accounts</Link> and connect this account again. Amplivid only reads your comments; it never
          posts, replies or deletes anything with this permission.
        </p>
      </>
    );
  }
  if (!stat?.commentsReadAt) {
    return (
      <>
        {heading}
        <p className="text-sm text-muted">Your comments will show here the next time the numbers update.</p>
      </>
    );
  }
  if (comments.length === 0) {
    return (
      <>
        {heading}
        <p className="text-sm text-muted">No one has commented on this account&apos;s posts yet.</p>
      </>
    );
  }
  const summary = stat.commentsSummary;
  const shown = newestComments(comments).slice(0, SHOWN_COMMENTS);
  return (
    <>
      {heading}
      {summary ? (
        <div className="mb-4 space-y-3 text-sm text-body">
          <p>{summary.overview}</p>
          {summary.themes.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5">
              {summary.themes.map((theme) => (
                <li key={theme.title}>
                  <span className="font-semibold text-ink">{theme.title}</span>
                  {theme.detail ? `: ${theme.detail}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
          {summary.questions.length > 0 ? (
            <div>
              <p className="font-semibold text-ink">Questions people asked</p>
              <ul className="list-disc space-y-1 pl-5">
                {summary.questions.map((question) => <li key={question}>{question}</li>)}
              </ul>
            </div>
          ) : null}
          {summary.ideas.length > 0 ? (
            <div>
              <p className="font-semibold text-ink">Ideas for your next posts</p>
              <ul className="list-disc space-y-1 pl-5">
                {summary.ideas.map((idea) => <li key={idea}>{idea}</li>)}
              </ul>
            </div>
          ) : null}
          <p className="text-muted">Written by AI from your {comments.length === 1 ? "newest comment" : `${comments.length} newest comments`}. It can be wrong.</p>
        </div>
      ) : null}
      <p className="mb-2 text-sm font-semibold text-ink">Newest comments</p>
      <ul className="space-y-2">
        {shown.map((c) => (
          <li key={c.id} className="rounded-xl border border-line bg-sunken px-4 py-3 text-sm">
            <p className="whitespace-pre-line break-words text-ink">{c.body.length > 500 ? `${c.body.slice(0, 500)}…` : c.body}</p>
            <p className="mt-1 text-muted">
              {c.publishedAt ? day.format(new Date(c.publishedAt)) : "Date unknown"}
              {c.likes ? ` · ${formatCount(c.likes)} ${c.likes === 1 ? "like" : "likes"}` : ""}
              {c.postTitle ? (
                <>
                  {" · on "}
                  {c.postUrl ? (
                    <a href={c.postUrl} target="_blank" rel="noopener noreferrer" className="underline decoration-line-strong underline-offset-2 hover:text-cyan">
                      {c.postTitle}
                    </a>
                  ) : (
                    c.postTitle
                  )}
                </>
              ) : null}
            </p>
          </li>
        ))}
      </ul>
      {comments.length > shown.length ? (
        <p className="mt-2 text-sm text-muted">Showing the newest {shown.length} of {comments.length} comments Amplivid has read.</p>
      ) : null}
    </>
  );
}

function Account({
  name,
  network,
  posts,
  stat,
  comments,
  commentsAccess,
  dates,
}: {
  name: string;
  network: string;
  posts: PostStat[];
  stat: AccountStat | undefined;
  comments: CommentStat[];
  commentsAccess: "yes" | "reconnect" | "no";
  dates: Formats;
}) {
  const { day, moment } = dates;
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
              Your best post, {summary.best.title ? <>&quot;{summary.best.title}&quot;</> : `from ${summary.best.publishedAt ? day.format(new Date(summary.best.publishedAt)) : "an unknown date"}`}, got {formatCount(summary.best.views)} views. That is{" "}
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
                          {p.title ?? NO_TITLE}
                        </a>
                      ) : (
                        (p.title ?? NO_TITLE)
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
      {commentsAccess !== "no" && (stat?.syncedAt || commentsAccess === "reconnect") ? (
        <Comments network={network} access={commentsAccess} comments={comments} stat={stat} day={day} />
      ) : null}
    </>
  );
}

async function Analysis() {
  const { workspace } = await requireWorkspace();
  const [connections, stats, timeZone] = await Promise.all([listConnections(workspace.id), loadStats(workspace.id), getTimeZone(workspace.id)]);
  const dates = formats(timeZone);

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
            comments={stats.comments.filter((comment) => comment.connectionId === c.id)}
            commentsAccess={c.status === "active" ? (stats.commentsAccess.get(c.id) ?? "no") : "no"}
            dates={dates}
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
        public videos, and only YouTube lets Amplivid read what people comment.
      </p>
      <Suspense fallback={<p className="text-muted">Loading your numbers…</p>}>
        <Analysis />
      </Suspense>
    </>
  );
}
