/** One public post by another account, saved for a campaign. A null number means the network gave none. */
export interface CompetitorPost {
  id: string;
  title: string | null;
  url: string | null;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  authorId: string;
  authorName: string | null;
  authorFollowers: number | null;
}

/** An account that keeps showing up for the campaign's subject. */
export interface Competitor {
  authorId: string;
  name: string | null;
  followers: number | null;
  posts: number;
  views: number;
  url: string;
}

export interface ResearchInsights {
  overview: string;
  patterns: { title: string; detail: string }[];
  ideas: { title: string; notes: string }[];
}

export interface ResearchState {
  topic: string;
  queries: string[];
  attemptedAt: string;
  researchedAt: string | null;
  error: string | null;
  insights: ResearchInsights | null;
}

/** How far back the search looks. */
export const RESEARCH_WINDOW_DAYS = 30;
/** Searches per look. Each one uses the app's small daily allowance of YouTube searches. */
export const RESEARCH_MAX_QUERIES = 2;
/** Posts asked for per search. */
export const RESEARCH_PER_QUERY = 25;
/** The wait before the same subject can be looked up again for a campaign. */
export const RESEARCH_GAP_MS = 24 * 60 * 60_000;
/** The wait between any two looks for a campaign, so a double click cannot run two. */
export const RESEARCH_RETRY_MS = 2 * 60_000;
/** Searches one workspace can use in a day, so one creator cannot use up everyone's. */
export const RESEARCH_WORKSPACE_DAILY = 6;
/** Saved posts older than this are not shown and are removed: YouTube's rules allow keeping its data 30 days. */
export const RESEARCH_KEEP_DAYS = 30;
/** Fewer posts than this is too little for the AI to find a pattern in. */
export const RESEARCH_MIN_FOR_INSIGHTS = 5;
export const TOPIC_MIN = 3;
export const TOPIC_MAX = 200;

/**
 * Whether a look may run now. A changed subject may run after the short wait;
 * the same subject waits a day after a look that worked.
 */
export function researchAllowed(
  last: { attemptedAt: string; researchedAt: string | null; topic: string } | null,
  topic: string,
  now: Date,
): boolean {
  if (!last) return true;
  if (now.getTime() - new Date(last.attemptedAt).getTime() < RESEARCH_RETRY_MS) return false;
  if (last.researchedAt === null || last.topic.trim().toLowerCase() !== topic.trim().toLowerCase()) return true;
  return now.getTime() - new Date(last.researchedAt).getTime() >= RESEARCH_GAP_MS;
}

/** Search terms as plain words: no quotes or search operators, short, no repeats. Falls back to the subject itself. */
export function cleanQueries(raw: readonly string[], topic: string): string[] {
  const tidy = (value: string) =>
    value
      .replace(/["“”|()<>]/g, " ")
      .replace(/(^|\s)-+(?=\S)/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim();
  const seen = new Set<string>();
  const queries: string[] = [];
  for (const value of [...raw, topic]) {
    const query = tidy(value);
    if (query.length < TOPIC_MIN || seen.has(query.toLowerCase())) continue;
    seen.add(query.toLowerCase());
    queries.push(query);
  }
  // The subject is only the fallback: it was added last, so it is cut when the AI gave enough.
  return queries.slice(0, RESEARCH_MAX_QUERIES);
}

/** How many times its account's follower count a post was viewed. Null without both numbers, or for a tiny account. */
export function reach(post: Pick<CompetitorPost, "views" | "authorFollowers">): number | null {
  if (post.views === null || post.authorFollowers === null || post.authorFollowers < 100) return null;
  return post.views / post.authorFollowers;
}

/** A post that travelled well past its account's own followers. */
export function isStandout(post: Pick<CompetitorPost, "views" | "authorFollowers">): boolean {
  const times = reach(post);
  return times !== null && times >= 3 && (post.views ?? 0) >= 1000;
}

/** Most viewed first. */
export function topPosts(posts: readonly CompetitorPost[], limit: number): CompetitorPost[] {
  return [...posts].sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, limit);
}

/** The accounts behind the posts: those with the most posts on the subject first, then the most views. */
export function competitors(posts: readonly CompetitorPost[], limit: number): Competitor[] {
  const byAuthor = new Map<string, Competitor>();
  for (const post of posts) {
    const found = byAuthor.get(post.authorId);
    if (found) {
      found.posts += 1;
      found.views += post.views ?? 0;
      found.name ??= post.authorName;
      found.followers ??= post.authorFollowers;
    } else {
      byAuthor.set(post.authorId, {
        authorId: post.authorId,
        name: post.authorName,
        followers: post.authorFollowers,
        posts: 1,
        views: post.views ?? 0,
        url: `https://www.youtube.com/channel/${encodeURIComponent(post.authorId)}`,
      });
    }
  }
  return [...byAuthor.values()].sort((a, b) => b.posts - a.posts || b.views - a.views).slice(0, limit);
}

/** The words shown when a look fails. */
export function researchErrorText(code: string): string {
  switch (code) {
    case "auth_expired":
    case "permission_missing":
      return "YouTube needs you to connect your account again. Go to Accounts, connect YouTube again, then try once more.";
    case "rate_limited":
    case "quota":
      return "Amplivid has used today's YouTube searches. They come back at midnight Pacific time. Try again tomorrow.";
    case "workspace_quota":
      return "You've used today's competitor searches. Try again tomorrow.";
    default:
      return "Couldn't search YouTube just now. Try again in a few minutes.";
  }
}
