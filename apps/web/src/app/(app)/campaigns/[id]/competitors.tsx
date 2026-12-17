import Link from "next/link";
import { ui } from "@/components/app/ui";
import { competitors, isStandout, reach, RESEARCH_WINDOW_DAYS, topPosts, type CompetitorPost, type ResearchState } from "@/lib/research";
import { ResearchForm, SaveIdea } from "../research";

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const number = (value: number | null) => (value === null ? "–" : compact.format(value));

/** Competitor research for one campaign: who else posts on the subject, their most viewed recent videos, and ideas built on them. */
export function Competitors({
  campaignId,
  ready,
  state,
  posts,
  timeZone,
}: {
  campaignId: string;
  ready: boolean;
  state: ResearchState | null;
  posts: CompetitorPost[];
  timeZone: string | null;
}) {
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: timeZone ?? "UTC" });
  const moment = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: timeZone ?? "UTC",
    timeZoneName: "short",
  });
  const accounts = competitors(posts, 8);
  const top = topPosts(posts, 15);
  const insights = posts.length > 0 ? (state?.insights ?? null) : null;

  return (
    <section aria-labelledby="competitors-heading" className="space-y-4">
      <div>
        <h2 id="competitors-heading" className={ui.h2}>Competitors</h2>
        <p className="mt-1 text-sm text-body">
          Amplivid finds other creators posting on this campaign&apos;s subject and their most viewed videos from the last {RESEARCH_WINDOW_DAYS} days. It
          searches YouTube only for now.
        </p>
      </div>

      {ready ? (
        <div className={ui.card}>
          <ResearchForm campaignId={campaignId} topic={state?.topic ?? ""} hasResults={posts.length > 0} />
        </div>
      ) : (
        <p className={ui.note}>
          Connect a YouTube account to use this. Amplivid searches YouTube through your own connection.{" "}
          <Link href="/accounts" className="underline">Go to Accounts</Link>
        </p>
      )}

      {state?.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}

      {state?.researchedAt && posts.length === 0 && !state.error ? (
        <p className="text-sm text-muted">No recent videos matched last time. Try describing the campaign in different words.</p>
      ) : null}

      {posts.length > 0 ? (
        <>
          {state?.researchedAt ? (
            <p className="text-sm text-muted">
              Looked up {moment.format(new Date(state.researchedAt))}
              {state.queries.length > 0 ? `, searching for ${state.queries.map((q) => `“${q}”`).join(" and ")}` : ""}.
            </p>
          ) : null}

          {insights ? (
            <div className={`${ui.card} space-y-4`}>
              <div>
                <h3 className="font-semibold text-ink">What is working</h3>
                <p className="mt-1 text-body">{insights.overview}</p>
              </div>
              {insights.patterns.length > 0 ? (
                <ul className="space-y-2">
                  {insights.patterns.map((p) => (
                    <li key={p.title} className="text-body">
                      <span className="font-semibold text-ink">{p.title}.</span> {p.detail}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div>
                <h3 className="font-semibold text-ink">Post ideas for this campaign</h3>
                <ul className="mt-2 space-y-4">
                  {insights.ideas.map((idea, index) => (
                    <li key={idea.title} className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
                      <p className="font-semibold text-ink">{idea.title}</p>
                      {idea.notes ? <p className="text-sm text-body">{idea.notes}</p> : null}
                      <SaveIdea campaignId={campaignId} index={index} />
                    </li>
                  ))}
                </ul>
              </div>
              <p className="text-sm text-muted">Written by AI from the video titles and numbers below. It has not watched the videos, and it can be wrong.</p>
            </div>
          ) : null}

          <div className={ui.card}>
            <h3 className="mb-3 font-semibold text-ink">Who is posting on this</h3>
            <ul className="divide-y divide-line">
              {accounts.map((a) => (
                <li key={a.authorId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                  <a href={a.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-ink underline">
                    {a.name ?? "Unnamed channel"}
                  </a>
                  <span className="text-sm text-body">
                    {a.followers === null ? "Subscribers hidden" : `${number(a.followers)} subscribers`} · {a.posts} {a.posts === 1 ? "video" : "videos"} found ·{" "}
                    {number(a.views)} views
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className={`${ui.card} overflow-x-auto`}>
            <h3 className="mb-3 font-semibold text-ink">Most viewed recent videos</h3>
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="pb-2 pr-3 font-semibold">Video</th>
                  <th scope="col" className="pb-2 pr-3 font-semibold">Posted</th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">Views</th>
                  <th scope="col" className="pb-2 text-right font-semibold">Views per subscriber</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-body">
                {top.map((p) => {
                  const times = reach(p);
                  return (
                    <tr key={p.id}>
                      <td className="py-2 pr-3">
                        {p.url ? (
                          <a href={p.url} target="_blank" rel="noopener noreferrer" className="text-ink underline">{p.title ?? "Untitled video"}</a>
                        ) : (
                          <span className="text-ink">{p.title ?? "Untitled video"}</span>
                        )}
                        <span className="block text-muted">
                          {p.authorName ?? "Unnamed channel"}
                          {isStandout(p) ? " · Standout" : ""}
                        </span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{p.publishedAt ? day.format(new Date(p.publishedAt)) : "–"}</td>
                      <td className="py-2 pr-3 text-right">{number(p.views)}</td>
                      <td className="py-2 text-right">{times === null ? "–" : `${times >= 10 ? Math.round(times) : times.toFixed(1)}×`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-3 text-sm text-muted">
              “Standout” marks a video seen at least 3 times more than its channel has subscribers. Numbers come from YouTube and are as of the last look.
            </p>
          </div>
        </>
      ) : null}
    </section>
  );
}
