/** Boosts ("repost what's working"): plain rules shared by the server and the browser. */
import { z } from "zod";

export const BOOST_METRICS = ["likes", "comments"] as const;
export type BoostMetric = (typeof BOOST_METRICS)[number];
export const BOOST_ACTIONS = ["reply_link", "repost"] as const;
export type BoostAction = (typeof BOOST_ACTIONS)[number];
export type BoostStatus = "waiting" | "approved" | "working" | "done" | "failed" | "skipped";

/** The most rules one account can have (the database enforces the same number). */
export const MAX_RULES_PER_ACCOUNT = 10;
/** A rule only looks at posts published this recently, so switching one on does not reach back through old posts. */
export const BOOST_WINDOW_DAYS = 30;
/** The most posts one rule may catch in a day, so one busy day cannot flood an account with comments or reposts. */
export const BOOST_DAILY_PER_RULE = 3;
/** An action left "working" this long means the server stopped mid-call. It may have happened, so it is never retried on its own. */
export const BOOST_STALE_MS = 15 * 60_000;

export const METRIC_LABELS: Record<BoostMetric, string> = { likes: "likes", comments: "comments" };
export const ACTION_LABELS: Record<BoostAction, string> = {
  reply_link: "Comment under it with my link",
  repost: "Post it again",
};

export const ruleInput = z
  .object({
    connectionId: z.uuid(),
    metric: z.enum(BOOST_METRICS),
    threshold: z.number().int("Use a whole number.").min(1, "The number must be at least 1.").max(100_000_000),
    action: z.enum(BOOST_ACTIONS),
    message: z.string().trim().max(500, "Keep the comment under 500 characters.").default(""),
    link: z
      .string()
      .trim()
      .max(500)
      .refine((v) => v === "" || isHttpsLink(v), "The link must start with https:// and have no spaces.")
      .default(""),
    automatic: z.boolean(),
  })
  .refine((r) => r.action !== "reply_link" || r.link !== "", { message: "Add the link to leave under the post.", path: ["link"] });
export type RuleInput = z.input<typeof ruleInput>;

export function isHttpsLink(value: string): boolean {
  if (!/^https:\/\/\S+$/.test(value)) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export interface BoostRule {
  id: string;
  connectionId: string;
  metric: BoostMetric;
  threshold: number;
  action: BoostAction;
  message: string;
  link: string | null;
  automatic: boolean;
  enabled: boolean;
  createdAt: string;
}

export interface BoostActionView {
  id: string;
  ruleId: string;
  connectionId: string;
  action: BoostAction;
  metric: BoostMetric;
  postTitle: string | null;
  postUrl: string | null;
  metricValue: number;
  status: BoostStatus;
  resultUrl: string | null;
  newPostId: string | null;
  error: string | null;
  createdAt: string;
}

/** The numbers of one post, as far as a rule needs them. */
export interface BoostCandidate {
  remoteId: string;
  title: string | null;
  url: string | null;
  publishedAt: string | null;
  likes: number | null;
  comments: number | null;
}

/** The comment a reply rule leaves: the creator's words, then the link. */
export function replyText(rule: Pick<BoostRule, "message" | "link">): string {
  return [rule.message.trim(), rule.link ?? ""].filter(Boolean).join(" ");
}

/**
 * The posts a rule should catch now: recent, at or past the number, not caught
 * before, and (for a repost) one Amplivid published, since only then do we
 * hold the file. Highest number first, at most what is left of today's allowance.
 */
export function postsToCatch(
  rule: Pick<BoostRule, "metric" | "threshold" | "action">,
  posts: readonly BoostCandidate[],
  seen: ReadonlySet<string>,
  repostable: ReadonlySet<string>,
  caughtToday: number,
  now: Date,
): (BoostCandidate & { value: number })[] {
  const room = Math.max(0, BOOST_DAILY_PER_RULE - caughtToday);
  if (room === 0) return [];
  const oldest = now.getTime() - BOOST_WINDOW_DAYS * 86_400_000;
  return posts
    .flatMap((p) => {
      const value = p[rule.metric];
      if (value === null || value < rule.threshold) return [];
      if (seen.has(p.remoteId)) return [];
      if (!p.publishedAt || new Date(p.publishedAt).getTime() < oldest) return [];
      if (rule.action === "repost" && !repostable.has(p.remoteId)) return [];
      return [{ ...p, value }];
    })
    .sort((a, b) => b.value - a.value)
    .slice(0, room);
}

/** One line that says what a rule does, for lists. */
export function describeRule(rule: Pick<BoostRule, "metric" | "threshold" | "action" | "automatic">): string {
  const what = rule.action === "reply_link" ? "comment under it with your link" : "post it again";
  const how = rule.automatic ? "by itself" : "after you say OK";
  return `When a post reaches ${rule.threshold.toLocaleString("en-US")} ${METRIC_LABELS[rule.metric]}, ${what}, ${how}.`;
}

/** Why an action failed, for the creator. `code` is the adapter's error code or one of ours. */
export function boostErrorText(code: string, networkLabel: string): string {
  switch (code) {
    case "auth_expired":
      return `${networkLabel} signed this account out. Reconnect it on the Accounts page, then try again.`;
    case "permission_missing":
      return `Amplivid doesn't have permission to do this on ${networkLabel}. Reconnect the account on the Accounts page and allow everything it asks for.`;
    case "rate_limited":
      return `${networkLabel} is limiting how often this can be done. Try again later.`;
    case "outcome_unknown":
    case "stale":
      return `${networkLabel} gave no clear answer, so this may have gone up anyway. Check the post on ${networkLabel} before trying again.`;
    case "not_supported":
      return `${networkLabel} doesn't let apps like Amplivid do this.`;
    case "post_gone":
      return "Amplivid no longer has this post or its files, so it can't post it again.";
    case "validation_failed":
      return `${networkLabel} refused the comment. Check the words and the link in the rule.`;
    default:
      return `Couldn't do this on ${networkLabel}. Try again later.`;
  }
}

/** What to tell the person when the database refuses to save a rule. */
export function ruleError(error: { code?: string; message?: string }): string {
  const message = error.message ?? "";
  if (message.includes("too_many_rules")) return `An account can have up to ${MAX_RULES_PER_ACCOUNT} rules. Remove one first.`;
  if (message.includes("not connected")) return "That account is no longer connected.";
  return "Couldn't save that. Try again.";
}
