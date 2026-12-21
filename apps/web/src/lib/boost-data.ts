import "server-only";
import { randomUUID } from "node:crypto";
import { NETWORK_LABELS, type SocialNetwork } from "@hypervivid/core";
import { isPublisherError, type AccountKind, type ConnectedAccount } from "@hypervivid/publishers";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { loadTokens } from "@/lib/publishing/store";
import { freshTokens, syncStats } from "@/lib/stats-data";
import { createAdminClient, type AdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  BOOST_STALE_MS,
  boostErrorText,
  postsToCatch,
  replyText,
  type BoostAction,
  type BoostActionView,
  type BoostMetric,
  type BoostRule,
  type BoostStatus,
} from "./boost";

const RULE_COLUMNS = "id, connection_id, metric, threshold, action, message, link, automatic, enabled, created_at";

interface RuleRow {
  id: string;
  connection_id: string;
  metric: BoostMetric;
  threshold: number;
  action: BoostAction;
  message: string;
  link: string | null;
  automatic: boolean;
  enabled: boolean;
  created_at: string;
}

const toRule = (r: RuleRow): BoostRule => ({
  id: r.id,
  connectionId: r.connection_id,
  metric: r.metric,
  threshold: r.threshold,
  action: r.action,
  message: r.message,
  link: r.link,
  automatic: r.automatic,
  enabled: r.enabled,
  createdAt: r.created_at,
});

/** The workspace's rules and what they caught lately. Read through RLS. */
export async function loadBoosts(workspaceId: string): Promise<{ rules: BoostRule[]; actions: BoostActionView[] }> {
  const supabase = await createClient();
  const ACTION_COLUMNS =
    "id, rule_id, connection_id, post_title, post_url, metric_value, status, result_url, new_post_id, error, created_at, boost_rules (action, metric)";
  // Catches waiting for an OK are loaded on their own: however much history piles up, none of them drops off the page.
  const [rules, waiting, history] = await Promise.all([
    supabase.from("boost_rules").select(RULE_COLUMNS).eq("workspace_id", workspaceId).order("created_at"),
    supabase
      .from("boost_actions")
      .select(ACTION_COLUMNS)
      .eq("workspace_id", workspaceId)
      .eq("status", "waiting")
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("boost_actions")
      .select(ACTION_COLUMNS)
      .eq("workspace_id", workspaceId)
      .neq("status", "waiting")
      .order("created_at", { ascending: false })
      .limit(60),
  ]);
  if (rules.error) throw new Error(`Could not load the rules: ${rules.error.message}`);
  const actionsError = waiting.error ?? history.error;
  if (actionsError) throw new Error(`Could not load what the rules did: ${actionsError.message}`);
  const actions = [...(waiting.data ?? []), ...(history.data ?? [])].sort((a, b) =>
    (b.created_at as string).localeCompare(a.created_at as string),
  );
  return {
    rules: ((rules.data ?? []) as RuleRow[]).map(toRule),
    actions: actions.map((a) => {
      const rule = a.boost_rules as unknown as { action: BoostAction; metric: BoostMetric } | null;
      return {
        id: a.id as string,
        ruleId: a.rule_id as string,
        connectionId: a.connection_id as string,
        action: rule?.action ?? "reply_link",
        metric: rule?.metric ?? "likes",
        postTitle: a.post_title as string | null,
        postUrl: a.post_url as string | null,
        metricValue: Number(a.metric_value),
        status: a.status as BoostStatus,
        resultUrl: a.result_url as string | null,
        newPostId: a.new_post_id as string | null,
        error: a.error as string | null,
        createdAt: a.created_at as string,
      };
    }),
  };
}

/** What each kind of rule can do on a network: comment needs the adapter and the permission, repost needs stats. */
export function boostSupport(network: SocialNetwork, scopes: readonly string[]): { stats: boolean; comment: "yes" | "reconnect" | "no" } {
  const adapter = getAdapter(network);
  const stats = typeof adapter?.listRecentPosts === "function";
  if (!adapter?.commentOnPost) return { stats, comment: "no" };
  return { stats, comment: !adapter.commentScope || scopes.includes(adapter.commentScope) ? "yes" : "reconnect" };
}

/** How many posts one "already caught?" question covers. */
const SEEN_CHUNK = 100;

interface ConnectionRow {
  id: string;
  network: SocialNetwork;
  account_kind: AccountKind;
  remote_id: string;
  display_name: string;
  scopes: string[] | null;
  status: string;
}

/**
 * Looks at the saved post numbers and records every post an enabled rule
 * should act on. A rule that asks first leaves the post waiting; an automatic
 * one approves it. The unique (rule, post) pair means a post is caught once.
 */
async function catchPosts(admin: AdminClient, workspaceId: string, now: Date): Promise<number> {
  const { data: ruleRows, error: rulesError } = await admin
    .from("boost_rules")
    .select(RULE_COLUMNS)
    .eq("workspace_id", workspaceId)
    .eq("enabled", true);
  if (rulesError) throw new Error(`Loading rules: ${rulesError.message}`);
  const rules = ((ruleRows ?? []) as RuleRow[]).map(toRule);
  if (rules.length === 0) return 0;

  const connectionIds = [...new Set(rules.map((r) => r.connectionId))];
  const dayStart = new Date(now.getTime() - 86_400_000).toISOString();
  const [posts, published] = await Promise.all([
    admin.from("network_posts").select("connection_id, remote_id, title, url, published_at, likes, comments").in("connection_id", connectionIds),
    admin
      .from("post_targets")
      .select("connection_id, remote_post_id")
      .in("connection_id", connectionIds)
      .eq("status", "published")
      .not("remote_post_id", "is", null),
  ]);
  if (posts.error) throw new Error(`Loading post numbers: ${posts.error.message}`);
  if (published.error) throw new Error(`Loading published posts: ${published.error.message}`);

  let caught = 0;
  for (const rule of rules) {
    const candidates = (posts.data ?? [])
      .filter((p) => p.connection_id === rule.connectionId)
      .map((p) => ({
        remoteId: p.remote_id as string,
        title: p.title as string | null,
        url: p.url as string | null,
        publishedAt: p.published_at as string | null,
        likes: p.likes === null ? null : Number(p.likes),
        comments: p.comments === null ? null : Number(p.comments),
      }));
    if (candidates.length === 0) continue;
    // Asked per rule and only about these posts, so a long history can never
    // be cut short and leave an already caught post looking new.
    const already = new Set<string>();
    for (let i = 0; i < candidates.length; i += SEEN_CHUNK) {
      const { data: seen, error: seenError } = await admin
        .from("boost_actions")
        .select("post_remote_id")
        .eq("rule_id", rule.id)
        .in("post_remote_id", candidates.slice(i, i + SEEN_CHUNK).map((p) => p.remoteId));
      if (seenError) throw new Error(`Loading earlier catches: ${seenError.message}`);
      for (const row of seen ?? []) already.add(row.post_remote_id as string);
    }
    const { count: today, error: todayError } = await admin
      .from("boost_actions")
      .select("id", { count: "exact", head: true })
      .eq("rule_id", rule.id)
      .gte("created_at", dayStart);
    if (todayError) throw new Error(`Counting today's catches: ${todayError.message}`);
    const hits = postsToCatch(
      rule,
      candidates,
      already,
      new Set((published.data ?? []).filter((t) => t.connection_id === rule.connectionId).map((t) => t.remote_post_id as string)),
      today ?? 0,
      now,
    );
    if (hits.length === 0) continue;
    const { data, error } = await admin
      .from("boost_actions")
      .upsert(
        hits.map((p) => ({
          workspace_id: workspaceId,
          rule_id: rule.id,
          connection_id: rule.connectionId,
          post_remote_id: p.remoteId,
          post_title: p.title,
          post_url: p.url,
          metric_value: p.value,
          status: rule.automatic ? "approved" : "waiting",
        })),
        { onConflict: "rule_id,post_remote_id", ignoreDuplicates: true },
      )
      .select("id");
    if (error) throw new Error(`Recording catches: ${error.message}`);
    caught += (data ?? []).length;
  }
  return caught;
}

class BoostFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Posts a post again: copies its words and files into a new post for the same account, due now. Returns the new post's id. */
async function repost(admin: AdminClient, workspaceId: string, connectionId: string, remotePostId: string): Promise<string> {
  const { data: target, error: targetError } = await admin
    .from("post_targets")
    .select("post_id")
    .eq("workspace_id", workspaceId)
    .eq("connection_id", connectionId)
    .eq("remote_post_id", remotePostId)
    .limit(1)
    .maybeSingle();
  if (targetError) throw new Error(`Finding the post: ${targetError.message}`);
  if (!target) throw new BoostFailure("post_gone");

  const [source, media] = await Promise.all([
    admin.from("posts").select("caption, title, format, visibility, campaign_id, tiktok_sound").eq("id", target.post_id).maybeSingle(),
    admin
      .from("post_media")
      .select("storage_path, kind, mime_type, size_bytes, position, width, height, duration_seconds, alt_text")
      .eq("post_id", target.post_id)
      .order("position"),
  ]);
  if (source.error) throw new Error(`Loading the post: ${source.error.message}`);
  if (media.error) throw new Error(`Loading the post's files: ${media.error.message}`);
  if (!source.data) throw new BoostFailure("post_gone");

  // Each post owns its files, so deleting either post never takes the other's.
  const copies: string[] = [];
  const removeCopies = async () => {
    if (copies.length) await admin.storage.from("post-media").remove(copies);
  };
  try {
    for (const m of media.data ?? []) {
      const from = m.storage_path as string;
      const extension = /\.[A-Za-z0-9]{1,8}$/.exec(from)?.[0] ?? "";
      const to = `${workspaceId}/reposts/${randomUUID()}${extension}`;
      const { error } = await admin.storage.from("post-media").copy(from, to);
      if (error) throw new BoostFailure("post_gone");
      copies.push(to);
    }
    const { data: post, error: postError } = await admin
      .from("posts")
      .insert({ workspace_id: workspaceId, ...source.data })
      .select("id")
      .single();
    if (postError || !post) throw new Error(`Saving the new post: ${postError?.message}`);
    try {
      if (copies.length) {
        const { error } = await admin.from("post_media").insert(
          (media.data ?? []).map((m, i) => ({ ...m, post_id: post.id, storage_path: copies[i] })),
        );
        if (error) throw new Error(`Attaching files: ${error.message}`);
      }
      const { error: targetInsert } = await admin.from("post_targets").insert({ post_id: post.id, connection_id: connectionId });
      if (targetInsert) throw new Error(`Adding the account: ${targetInsert.message}`);
      const { error: schedule } = await admin.from("posts").update({ status: "scheduled", publish_at: new Date().toISOString() }).eq("id", post.id);
      if (schedule) throw new Error(`Scheduling: ${schedule.message}`);
    } catch (error) {
      await admin.from("posts").delete().eq("id", post.id);
      throw error;
    }
    return post.id as string;
  } catch (error) {
    await removeCopies();
    throw error;
  }
}

/**
 * Does every approved action in the workspace. Each is claimed first (approved
 * -> working in one statement), so two runs never do the same one, and a
 * failure is final until the creator asks again: a comment or a post whose
 * answer was lost may be live.
 */
async function runApproved(admin: AdminClient, workspaceId: string): Promise<{ done: number; failed: number }> {
  const result = { done: 0, failed: 0 };
  const { data: open, error } = await admin
    .from("boost_actions")
    .select("id, rule_id, connection_id, post_remote_id")
    .eq("workspace_id", workspaceId)
    .eq("status", "approved")
    .order("created_at")
    .limit(20);
  if (error) throw new Error(`Loading approved actions: ${error.message}`);
  let key: CryptoKey | undefined;

  for (const action of open ?? []) {
    const { data: claimed, error: claimError } = await admin
      .from("boost_actions")
      .update({ status: "working" })
      .eq("id", action.id)
      .eq("status", "approved")
      .select("id");
    if (claimError) throw new Error(`Claiming an action: ${claimError.message}`);
    if (!claimed?.length) continue;

    let network: SocialNetwork | undefined;
    try {
      const [rule, conn] = await Promise.all([
        admin.from("boost_rules").select(RULE_COLUMNS).eq("id", action.rule_id).maybeSingle(),
        admin
          .from("social_connections")
          .select("id, network, account_kind, remote_id, display_name, scopes, status")
          .eq("workspace_id", workspaceId)
          .eq("id", action.connection_id)
          .maybeSingle(),
      ]);
      if (rule.error) throw new Error(`Loading the rule: ${rule.error.message}`);
      if (conn.error) throw new Error(`Loading the account: ${conn.error.message}`);
      if (!rule.data || !conn.data) throw new BoostFailure("post_gone");
      const r = toRule(rule.data as RuleRow);
      const c = conn.data as ConnectionRow;
      network = c.network;

      let patch: Record<string, unknown>;
      if (r.action === "repost") {
        patch = { new_post_id: await repost(admin, workspaceId, c.id, action.post_remote_id as string) };
      } else {
        const adapter = getAdapter(c.network);
        if (!adapter?.commentOnPost) throw new BoostFailure("not_supported");
        if (adapter.commentScope && !(c.scopes ?? []).includes(adapter.commentScope)) throw new BoostFailure("permission_missing");
        key ??= await tokenKey();
        const stored = await loadTokens(admin, key, c.id, c.scopes ?? []);
        if (!stored) throw new BoostFailure("auth_expired");
        const tokens = await freshTokens(admin, key, adapter, c.id, stored);
        const account: ConnectedAccount = { network: c.network, kind: c.account_kind, remoteId: c.remote_id, displayName: c.display_name };
        const posted = await adapter.commentOnPost({ tokens }, account, action.post_remote_id as string, replyText(r));
        patch = { result_url: posted.url?.startsWith("https://") ? posted.url.slice(0, 2000) : null };
      }
      const { error: saveError } = await admin.from("boost_actions").update({ status: "done", error: null, ...patch }).eq("id", action.id);
      if (saveError) {
        // The comment or the new post exists by now. Calling this an ordinary failure would invite a second one, so it is recorded as "may have gone up".
        console.error(`Saving the result of boost action ${action.id as string} failed`, saveError.message);
        throw new BoostFailure("outcome_unknown");
      }
      result.done += 1;
    } catch (failure) {
      result.failed += 1;
      console.error(`Boost action ${action.id as string} failed`, failure);
      const code = failure instanceof BoostFailure ? failure.code : isPublisherError(failure) ? failure.code : "unknown";
      await admin
        .from("boost_actions")
        .update({ status: "failed", error: boostErrorText(code, network ? NETWORK_LABELS[network] : "the network") })
        .eq("id", action.id);
    }
  }
  return result;
}

export interface BoostRun {
  caught: number;
  done: number;
  failed: number;
}

/**
 * One pass for one workspace: fail what was left mid-call, catch posts that
 * reached their number, and do what is approved. Uses the service role, so the
 * caller must already have checked that the user belongs to this workspace
 * (or be the scheduled job).
 */
export async function runBoosts(workspaceId: string, admin: AdminClient = createAdminClient()): Promise<BoostRun> {
  const now = new Date();
  const { error: staleError } = await admin
    .from("boost_actions")
    .update({ status: "failed", error: boostErrorText("stale", "the network") })
    .eq("workspace_id", workspaceId)
    .eq("status", "working")
    .lt("updated_at", new Date(now.getTime() - BOOST_STALE_MS).toISOString());
  if (staleError) throw new Error(`Failing stale actions: ${staleError.message}`);
  const caught = await catchPosts(admin, workspaceId, now);
  return { caught, ...(await runApproved(admin, workspaceId)) };
}

/** The scheduled job: fresh numbers, then one pass, for every workspace with a rule switched on. */
export async function runAllBoosts(): Promise<{ workspaces: number; caught: number; done: number; failed: number; errors: number }> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("boost_rules").select("workspace_id").eq("enabled", true);
  if (error) throw new Error(`Loading rules: ${error.message}`);
  const workspaces = [...new Set((data ?? []).map((r) => r.workspace_id as string))];
  const total = { workspaces: workspaces.length, caught: 0, done: 0, failed: 0, errors: 0 };
  for (const workspaceId of workspaces) {
    try {
      // No AI summary here: nobody is signed in, and the summary is the creator's to spend.
      await syncStats(workspaceId, { ai: false });
      const run = await runBoosts(workspaceId, admin);
      total.caught += run.caught;
      total.done += run.done;
      total.failed += run.failed;
    } catch (failure) {
      total.errors += 1;
      console.error(`Boost run for workspace ${workspaceId} failed`, failure);
    }
  }
  return total;
}

/**
 * The creator's answer on one caught post: approve it, skip it, or try a
 * failed one again. Scoped to the workspace, and only from a state the answer
 * makes sense in. Returns false when nothing changed.
 */
export async function decideBoost(workspaceId: string, actionId: string, decision: "approve" | "skip" | "retry"): Promise<boolean> {
  const admin = createAdminClient();
  const from = decision === "retry" ? "failed" : "waiting";
  const { data, error } = await admin
    .from("boost_actions")
    .update({ status: decision === "skip" ? "skipped" : "approved", error: null })
    .eq("workspace_id", workspaceId)
    .eq("id", actionId)
    .eq("status", from)
    .select("id");
  if (error) throw new Error(`Saving the answer: ${error.message}`);
  return (data ?? []).length > 0;
}
