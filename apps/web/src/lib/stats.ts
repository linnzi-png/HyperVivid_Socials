import type { SocialNetwork } from "@hypervivid/core";
import { COMMENTS_MIN_FOR_SUMMARY, type CommentsSummary } from "./ai/comments";

/** One post on a connected account, as the network reported it. A null number means the network gave none. */
export interface PostStat {
  id: string;
  connectionId: string;
  network: SocialNetwork;
  title: string | null;
  url: string | null;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
}

export interface AccountStat {
  followers: number | null;
  syncedAt: string | null;
  attemptedAt: string | null;
  error: string | null;
  /** When comments were last read; null when they never were. */
  commentsReadAt: string | null;
  commentsSummary: CommentsSummary | null;
}

/** One comment someone left on a connected account's post. Who wrote it is not kept. */
export interface CommentStat {
  id: string;
  connectionId: string;
  body: string;
  likes: number | null;
  publishedAt: string | null;
  /** The title of the post it was left on, when that post is among the ones we keep. */
  postTitle: string | null;
  postUrl: string | null;
}

export interface AccountSummary {
  posts: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  /** Mean views of the posts that have a view count, or null when none has. */
  averageViews: number | null;
  /** Likes, comments and shares per view, over posts with views. Null when there are no views. */
  engagementRate: number | null;
  best: PostStat | null;
  /** How many times the best post's views beat the average of the others. Null with fewer than three posts. */
  bestVsRest: number | null;
}

/** How many of an account's newest posts are read and kept. */
export const STATS_POST_LIMIT = 50;
/** The shortest wait between two reads of the same account, so a creator's clicks can't use up the network's allowance. */
export const STATS_MIN_GAP_MS = 10 * 60_000;
/** How many of an account's newest comments are read and kept. One request to YouTube. */
export const COMMENTS_LIMIT = 100;
/** The shortest wait between two AI summaries of one account's comments. */
export const COMMENTS_SUMMARY_GAP_MS = 24 * 60 * 60_000;
/** After this long the page reads fresh numbers by itself when it is opened. */
export const STATS_STALE_MS = 6 * 60 * 60_000;

const interactions = (p: PostStat) => (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0);

export function summarizeAccount(posts: readonly PostStat[]): AccountSummary {
  const sum = (pick: (p: PostStat) => number | null) => posts.reduce((total, p) => total + (pick(p) ?? 0), 0);
  const viewed = posts.filter((p): p is PostStat & { views: number } => p.views !== null);
  const views = sum((p) => p.views);
  const withViews = viewed.filter((p) => p.views > 0);
  const viewsWithViews = withViews.reduce((total, p) => total + p.views, 0);

  let best: (PostStat & { views: number }) | null = null;
  for (const p of viewed) if (!best || p.views > best.views) best = p;

  let bestVsRest: number | null = null;
  if (best && viewed.length >= 3) {
    const restAverage = (views - best.views) / (viewed.length - 1);
    if (restAverage > 0) bestVsRest = best.views / restAverage;
  }

  return {
    posts: posts.length,
    views,
    likes: sum((p) => p.likes),
    comments: sum((p) => p.comments),
    shares: sum((p) => p.shares),
    averageViews: viewed.length > 0 ? views / viewed.length : null,
    engagementRate: viewsWithViews > 0 ? withViews.reduce((total, p) => total + interactions(p), 0) / viewsWithViews : null,
    best: best && best.views > 0 ? best : null,
    bestVsRest,
  };
}

/** Newest first; posts without a date go last. */
export function newestFirst(posts: readonly PostStat[]): PostStat[] {
  return [...posts].sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}

/** Most viewed first; posts without a view count go last. */
export function mostViewed(posts: readonly PostStat[]): PostStat[] {
  return [...posts].sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
}

/** 950, 1.2K, 34K, 5.6M. A dash when the network gave no number. */
export function formatCount(value: number | null): string {
  if (value === null) return "–";
  const short = (n: number, unit: string) => `${n >= 100 ? Math.round(n) : Math.round(n * 10) / 10}${unit}`;
  if (value >= 999_950) return short(value / 1_000_000, "M");
  if (value >= 1_000) return short(value / 1_000, "K");
  return String(Math.round(value));
}

export function formatRate(rate: number | null): string {
  if (rate === null) return "–";
  const percent = rate * 100;
  return `${percent >= 10 ? Math.round(percent) : Math.round(percent * 10) / 10}%`;
}

/** True when enough time has passed since the last try to ask the network again. */
export function syncAllowed(attemptedAt: string | null, now: Date): boolean {
  return attemptedAt === null || now.getTime() - new Date(attemptedAt).getTime() >= STATS_MIN_GAP_MS;
}

/** True when the page should read fresh numbers without being asked. */
export function syncIsStale(account: AccountStat | undefined, now: Date): boolean {
  if (!account) return true;
  if (!syncAllowed(account.attemptedAt, now)) return false;
  return account.syncedAt === null || now.getTime() - new Date(account.syncedAt).getTime() >= STATS_STALE_MS;
}

/** Why a read failed, for the creator. `code` is the adapter's error code. */
export function statsErrorText(code: string, networkLabel: string): string {
  switch (code) {
    case "auth_expired":
      return `${networkLabel} signed this account out. Reconnect it on the Accounts page.`;
    case "permission_missing":
      return `Amplivid doesn't have permission to read this account's numbers. Reconnect it on the Accounts page and allow everything ${networkLabel} asks for.`;
    case "rate_limited":
      return `${networkLabel} is limiting how often numbers can be read. Try again later.`;
    case "network_unavailable":
      return `${networkLabel} didn't answer. Try again in a few minutes.`;
    default:
      return `Couldn't read the numbers from ${networkLabel}. Try again later.`;
  }
}

/**
 * True when the comments deserve a new AI summary: there are enough of them,
 * they are not the set the last summary was written from, and the last
 * summary is at least a day old.
 */
export function commentsSummaryDue(
  state: { count: number; key: string; summaryKey: string | null; summarizedAt: string | null },
  now: Date,
): boolean {
  if (state.count < COMMENTS_MIN_FOR_SUMMARY) return false;
  if (state.summaryKey === state.key) return false;
  if (!state.summarizedAt) return true;
  return now.getTime() - new Date(state.summarizedAt).getTime() >= COMMENTS_SUMMARY_GAP_MS;
}

/** Newest first; comments with no date go last. */
export function newestComments(comments: readonly CommentStat[]): CommentStat[] {
  return [...comments].sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}
