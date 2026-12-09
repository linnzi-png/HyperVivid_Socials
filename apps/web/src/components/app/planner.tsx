"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { setWeeklyGoal } from "@/app/(app)/home/actions";
import { ui } from "@/components/app/ui";
import { addDays, coversDay, dayKey, DEFAULT_CAMPAIGN_COLOR, goalStreak, monthGrid, startOfWeek, weeklyCounts } from "@/lib/planner";
import type { CampaignView, PlannerPost } from "@/lib/planner-data";

const WEEKS_SHOWN = 8;
const WEEKS_COUNTED = 26;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const STATE_LABEL: Record<PlannerPost["state"], string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
};

const STATE_DOT: Record<PlannerPost["state"], string> = {
  draft: "bg-muted",
  scheduled: "bg-cyan",
  published: "bg-spectrum-green",
  failed: "bg-spectrum-red",
  cancelled: "bg-muted",
};

const subscribe = () => () => {};

/**
 * Dates here are in the creator's own time zone, which the server doesn't
 * know, so the planner draws only once it is running in the browser.
 */
function useInBrowser(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

function postHref(post: PlannerPost): string {
  return post.state === "draft" || post.state === "scheduled" ? `/posts/${post.id}/edit` : "/posts";
}

export function GoalCard({ goal, posts }: { goal: number; posts: PlannerPost[] }) {
  const inBrowser = useInBrowser();
  const [now] = useState(() => new Date());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const stats = useMemo(() => {
    const published = posts.flatMap((p) => (p.publishedAt ? [new Date(p.publishedAt)] : []));
    const counts = weeklyCounts(published, now, WEEKS_COUNTED);
    const weekStart = startOfWeek(now);
    const weekEnd = addDays(weekStart, 7);
    const planned = posts.filter((p) => {
      if (p.state !== "scheduled" || !p.at) return false;
      const at = new Date(p.at);
      return at >= weekStart && at < weekEnd;
    }).length;
    return { counts, done: counts.at(-1) ?? 0, lastWeek: counts.at(-2) ?? 0, planned, streak: goalStreak(counts, goal) };
  }, [posts, now, goal]);

  if (!inBrowser) return <section className={`${ui.card} min-h-40`} aria-busy="true" />;

  const { counts, done, lastWeek, planned, streak } = stats;
  const left = Math.max(0, goal - done);
  const recent = counts.slice(-WEEKS_SHOWN);
  const tallest = Math.max(goal, ...recent);

  return (
    <section className={ui.card} aria-labelledby="goal-heading">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="goal-heading" className={ui.h2}>This week</h2>
          <p className="mt-1 text-ink">
            <span className="font-display text-3xl font-semibold">{done}</span> of {goal} post{goal === 1 ? "" : "s"} published
          </p>
          <p className="mt-1 text-sm text-muted">
            {left === 0
              ? "Goal met. Nice work."
              : planned >= left
                ? `${planned} more scheduled, which gets you there.`
                : planned > 0
                  ? `${planned} more scheduled. Plan ${left - planned} more to reach your goal.`
                  : `Plan ${left} more to reach your goal.`}
          </p>
        </div>
        <div className="text-right">
          <p className="font-display text-3xl font-semibold text-ink">{streak}</p>
          <p className="text-sm text-muted">week{streak === 1 ? "" : "s"} in a row on goal</p>
        </div>
      </div>

      <div
        className="mt-4 h-2 overflow-hidden rounded-full bg-raised"
        role="progressbar"
        aria-label="Posts published this week"
        aria-valuemin={0}
        aria-valuemax={goal}
        aria-valuenow={Math.min(done, goal)}
      >
        <div className="h-full rounded-full bg-spectrum-green" style={{ width: `${Math.min(100, (done / goal) * 100)}%` }} />
      </div>

      <div className="mt-5 flex items-end gap-2" role="img" aria-label={`Posts published in each of the last ${recent.length} weeks: ${recent.join(", ")}`}>
        {recent.map((count, i) => (
          <div key={i} className="flex flex-1 flex-col items-center gap-1">
            <div className="flex h-12 w-full items-end">
              <div
                className={`w-full rounded-t ${count >= goal ? "bg-spectrum-green" : "bg-line-strong"}`}
                style={{ height: `${Math.max(6, (count / tallest) * 100)}%` }}
              />
            </div>
            <span className="text-xs text-muted">{i === recent.length - 1 ? "Now" : count}</span>
          </div>
        ))}
      </div>

      <p className="mt-4 text-sm text-muted">
        Last week: {lastWeek} post{lastWeek === 1 ? "" : "s"} published{lastWeek >= goal ? ", goal met." : `, ${goal - lastWeek} short of your goal.`}
      </p>

      <div className="mt-3">
        {editing ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setProblem(null);
              start(async () => {
                const result = await setWeeklyGoal(draft);
                if (result) setProblem(result.error);
                else setEditing(false);
              });
            }}
          >
            <div>
              <label htmlFor="weekly-goal" className={ui.label}>Posts a week</label>
              <input
                id="weekly-goal"
                type="number"
                min={1}
                max={50}
                value={draft}
                onChange={(e) => setDraft(Number(e.target.value))}
                className={`${ui.input} w-28`}
              />
            </div>
            <button type="submit" disabled={pending} className={ui.secondary}>{pending ? "Saving…" : "Save goal"}</button>
            <button type="button" className="text-sm text-muted underline" onClick={() => setEditing(false)}>Cancel</button>
            {problem ? <p role="alert" className={`${ui.error} w-full`}>{problem}</p> : null}
          </form>
        ) : (
          <button type="button" className="text-sm font-semibold text-body underline hover:text-ink" onClick={() => { setDraft(goal); setEditing(true); }}>
            Change goal
          </button>
        )}
      </div>
    </section>
  );
}

export function PlannerCalendar({ posts, campaigns }: { posts: PlannerPost[]; campaigns: CampaignView[] }) {
  const inBrowser = useInBrowser();
  const [now] = useState(() => new Date());
  const [shown, setShown] = useState(() => ({ year: now.getFullYear(), month: now.getMonth() }));

  const byDay = useMemo(() => {
    const map = new Map<string, PlannerPost[]>();
    for (const post of posts) {
      if (!post.at || post.state === "cancelled") continue;
      const key = dayKey(new Date(post.at));
      map.set(key, [...(map.get(key) ?? []), post]);
    }
    return map;
  }, [posts]);

  if (!inBrowser) return <section className={`${ui.card} min-h-96`} aria-busy="true" />;

  const weeks = monthGrid(shown.year, shown.month);
  const today = dayKey(now);
  const title = new Date(shown.year, shown.month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const move = (by: number) => {
    const next = new Date(shown.year, shown.month + by, 1);
    setShown({ year: next.getFullYear(), month: next.getMonth() });
  };
  const inMonth = weeks.flat().filter((d) => d.getMonth() === shown.month);
  const busyDays = inMonth.filter((d) => byDay.has(dayKey(d)));
  const monthCampaigns = campaigns.filter((c) => inMonth.some((d) => coversDay(c, dayKey(d))));
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  return (
    <section aria-labelledby="calendar-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="calendar-heading" className={ui.h2} aria-live="polite">{title}</h2>
        <div className="flex gap-2">
          <button type="button" className={ui.secondary} onClick={() => move(-1)} aria-label="Previous month">←</button>
          <button type="button" className={ui.secondary} onClick={() => setShown({ year: now.getFullYear(), month: now.getMonth() })}>Today</button>
          <button type="button" className={ui.secondary} onClick={() => move(1)} aria-label="Next month">→</button>
        </div>
      </div>

      {monthCampaigns.length ? (
        <ul className="mb-3 flex flex-wrap gap-2 text-sm">
          {monthCampaigns.map((c) => (
            <li key={c.id}>
              <Link href={`/campaigns/${c.id}`} className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1 text-body hover:bg-raised hover:text-ink">
                <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: c.color ?? DEFAULT_CAMPAIGN_COLOR }} />
                {c.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Month grid, for screens wide enough to hold seven columns. */}
      <div className="hidden overflow-hidden rounded-2xl border border-line sm:block">
        <div className="grid grid-cols-7 border-b border-line bg-card text-xs font-semibold text-muted">
          {WEEKDAYS.map((d) => (
            <div key={d} className="px-2 py-2">{d}</div>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={dayKey(week[0]!)} className="grid grid-cols-7 border-b border-line last:border-b-0">
            {week.map((date) => {
              const key = dayKey(date);
              const dayPosts = byDay.get(key) ?? [];
              const running = campaigns.filter((c) => coversDay(c, key));
              const outside = date.getMonth() !== shown.month;
              return (
                <div key={key} className={`min-h-28 border-r border-line p-1.5 last:border-r-0 ${outside ? "bg-sunken/60" : "bg-card"}`}>
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={`inline-flex size-6 items-center justify-center rounded-full text-xs ${
                        key === today ? "bg-indigo font-semibold text-white" : outside ? "text-muted" : "text-body"
                      }`}
                    >
                      {date.getDate()}
                    </span>
                    {key >= today ? (
                      <Link
                        href={`/compose?date=${key}`}
                        className="rounded px-1 text-sm text-muted hover:bg-raised hover:text-ink"
                        aria-label={`Create a post for ${date.toLocaleDateString(undefined, { dateStyle: "long" })}`}
                      >
                        +
                      </Link>
                    ) : null}
                  </div>
                  {running.length ? (
                    <div className="mb-1 flex gap-0.5" aria-hidden="true">
                      {running.map((c) => (
                        <span key={c.id} title={c.name} className="h-1 flex-1 rounded-full" style={{ background: c.color ?? DEFAULT_CAMPAIGN_COLOR }} />
                      ))}
                    </div>
                  ) : null}
                  <ul className="space-y-1">
                    {dayPosts.slice(0, 3).map((post) => (
                      <li key={post.id}>
                        <Link
                          href={postHref(post)}
                          className="flex items-center gap-1.5 rounded bg-raised px-1.5 py-1 text-xs text-ink hover:bg-line"
                          title={`${STATE_LABEL[post.state]}: ${post.label}`}
                        >
                          <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${STATE_DOT[post.state]}`} />
                          <span className="truncate">{post.label}</span>
                          <span className="sr-only">, {STATE_LABEL[post.state]}</span>
                        </Link>
                      </li>
                    ))}
                    {dayPosts.length > 3 ? <li className="px-1.5 text-xs text-muted">+{dayPosts.length - 3} more</li> : null}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* The same month as a list, for phones. */}
      <div className="sm:hidden">
        {busyDays.length === 0 ? (
          <p className="text-muted">Nothing planned this month yet.</p>
        ) : (
          <ul className="space-y-3">
            {busyDays.map((date) => {
              const key = dayKey(date);
              return (
                <li key={key} className={ui.card}>
                  <p className="mb-2 text-sm font-semibold text-ink">
                    {date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}
                    {key === today ? " · Today" : ""}
                  </p>
                  <ul className="space-y-2">
                    {(byDay.get(key) ?? []).map((post) => (
                      <li key={post.id}>
                        <Link href={postHref(post)} className="flex items-start gap-2 text-sm text-ink">
                          <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${STATE_DOT[post.state]}`} />
                          <span>
                            {post.label}
                            <span className="block text-muted">{time(post.at!)} · {STATE_LABEL[post.state]}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="What the dots mean">
        {(["scheduled", "published", "failed", "draft"] as const).map((state) => (
          <li key={state} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2 rounded-full ${STATE_DOT[state]}`} />
            {STATE_LABEL[state]}
          </li>
        ))}
      </ul>
    </section>
  );
}
