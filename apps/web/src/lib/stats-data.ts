import "server-only";
import { createHash } from "node:crypto";
import { NETWORK_LABELS, type SocialNetwork } from "@hypervivid/core";
import { isPublisherError, type AccountKind, type AuthTokens, type ConnectedAccount, type PublisherAdapter } from "@hypervivid/publishers";
import { AI_DAILY_LIMIT } from "@/lib/ai/captions";
import { aiWritingEnabled, summarizeComments } from "@/lib/ai/claude";
import { COMMENTS_MIN_FOR_SUMMARY, cleanCommentsSummary } from "@/lib/ai/comments";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { loadTokens, storeTokens } from "@/lib/publishing/store";
import { createAdminClient, type AdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  COMMENTS_LIMIT,
  STATS_MIN_GAP_MS,
  STATS_POST_LIMIT,
  commentsSummaryDue,
  statsErrorText,
  syncAllowed,
  type AccountStat,
  type CommentStat,
  type PostStat,
} from "./stats";

const REFRESH_MARGIN_MS = 2 * 60_000;

const count = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** Saved posts, comments and account numbers for the workspace. Read through RLS. */
export async function loadStats(workspaceId: string): Promise<{
  posts: PostStat[];
  comments: CommentStat[];
  accounts: Map<string, AccountStat>;
  /** Per connected account: whether its comments can be read. */
  commentsAccess: Map<string, "yes" | "reconnect" | "no">;
}> {
  const supabase = await createClient();
  const [posts, comments, accounts, connections] = await Promise.all([
    supabase
      .from("network_posts")
      .select("id, connection_id, network, remote_id, title, url, published_at, views, likes, comments, shares")
      .eq("workspace_id", workspaceId),
    supabase.from("network_comments").select("id, connection_id, post_remote_id, body, likes, published_at").eq("workspace_id", workspaceId),
    supabase
      .from("connection_stats")
      .select("connection_id, followers, synced_at, attempted_at, error, comments_read_at, comments_summary")
      .eq("workspace_id", workspaceId),
    supabase.from("social_connections").select("id, network, scopes").eq("workspace_id", workspaceId),
  ]);
  if (connections.error) throw new Error(`Could not load connected accounts: ${connections.error.message}`);
  if (posts.error) throw new Error(`Could not load post numbers: ${posts.error.message}`);
  if (comments.error) throw new Error(`Could not load comments: ${comments.error.message}`);
  if (accounts.error) throw new Error(`Could not load account numbers: ${accounts.error.message}`);
  const postOf = new Map((posts.data ?? []).map((p) => [`${p.connection_id as string}:${p.remote_id as string}`, p]));
  return {
    commentsAccess: new Map(
      (connections.data ?? []).map((c) => [c.id as string, commentsAccess(c.network as SocialNetwork, (c.scopes as string[] | null) ?? [])]),
    ),
    posts: (posts.data ?? []).map((p) => ({
      id: p.id as string,
      connectionId: p.connection_id as string,
      network: p.network as SocialNetwork,
      title: p.title as string | null,
      url: p.url as string | null,
      publishedAt: p.published_at as string | null,
      views: count(p.views),
      likes: count(p.likes),
      comments: count(p.comments),
      shares: count(p.shares),
    })),
    comments: (comments.data ?? []).map((c) => {
      const post = c.post_remote_id ? postOf.get(`${c.connection_id as string}:${c.post_remote_id as string}`) : undefined;
      return {
        id: c.id as string,
        connectionId: c.connection_id as string,
        body: c.body as string,
        likes: count(c.likes),
        publishedAt: c.published_at as string | null,
        postTitle: (post?.title as string | null | undefined) ?? null,
        postUrl: (post?.url as string | null | undefined) ?? null,
      };
    }),
    accounts: new Map(
      (accounts.data ?? []).map((a) => [
        a.connection_id as string,
        {
          followers: count(a.followers),
          syncedAt: a.synced_at as string | null,
          attemptedAt: a.attempted_at as string | null,
          error: a.error as string | null,
          commentsReadAt: a.comments_read_at as string | null,
          commentsSummary: cleanCommentsSummary(a.comments_summary),
        },
      ]),
    ),
  };
}

/** True for a network whose adapter can list an account's own posts. */
export function statsReady(network: SocialNetwork): boolean {
  return typeof getAdapter(network)?.listRecentPosts === "function";
}

/**
 * Whether comments can be read on this account: "no" when the network gives
 * none to apps like ours, "reconnect" when the account was connected before
 * we asked for that permission, "yes" otherwise.
 */
export function commentsAccess(network: SocialNetwork, scopes: readonly string[]): "yes" | "reconnect" | "no" {
  const adapter = getAdapter(network);
  if (!adapter?.listRecentComments) return "no";
  return !adapter.commentsScope || scopes.includes(adapter.commentsScope) ? "yes" : "reconnect";
}

interface ConnectionRow {
  id: string;
  network: SocialNetwork;
  account_kind: AccountKind;
  remote_id: string;
  display_name: string;
  scopes: string[];
}

const https = (value: string | undefined, max: number) => (value && value.startsWith("https://") && value.length <= max ? value : null);

export async function freshTokens(admin: AdminClient, key: CryptoKey, adapter: PublisherAdapter, connectionId: string, tokens: AuthTokens) {
  const expiresAt = tokens.expiresAt?.getTime();
  if (expiresAt === undefined || expiresAt - REFRESH_MARGIN_MS > Date.now() || !tokens.refreshToken) return tokens;
  const renewed = await adapter.refreshTokens(tokens);
  await storeTokens(admin, key, connectionId, renewed);
  return renewed;
}

/** Asks whether the workspace may spend one more of today's AI requests, and counts it when it may. */
type AiAllowance = () => Promise<boolean>;

/**
 * Reads the account's newest comments and replaces the saved ones, then asks
 * the AI what they say when that is due. Throws when the read or the save
 * fails; a failed summary only leaves the old one in place.
 */
async function syncComments(
  admin: AdminClient,
  workspaceId: string,
  conn: ConnectionRow,
  adapter: PublisherAdapter,
  tokens: AuthTokens,
  account: ConnectedAccount,
  titles: ReadonlyMap<string, string>,
  allowAi: AiAllowance,
) {
  const startedAt = new Date();
  const comments = await adapter.listRecentComments!({ tokens }, account, COMMENTS_LIMIT);
  if (comments.length > 0) {
    const { error } = await admin.from("network_comments").upsert(
      comments.map((c) => ({
        workspace_id: workspaceId,
        connection_id: conn.id,
        network: conn.network,
        remote_id: c.remoteCommentId.slice(0, 200),
        post_remote_id: c.remotePostId?.slice(0, 200) ?? null,
        body: c.text.slice(0, 10_000),
        likes: c.likes ?? null,
        published_at: c.publishedAt?.toISOString() ?? null,
        fetched_at: startedAt.toISOString(),
      })),
      { onConflict: "connection_id,remote_id" },
    );
    if (error) throw new Error(`Saving comments: ${error.message}`);
  }
  // A comment the network no longer lists (deleted, or older than the newest we keep) goes from here too.
  const { error: pruneError } = await admin.from("network_comments").delete().eq("connection_id", conn.id).lt("fetched_at", startedAt.toISOString());
  if (pruneError) throw new Error(`Removing old comments: ${pruneError.message}`);

  const { data: current, error: readError } = await admin
    .from("connection_stats")
    .select("comments_summary_key, comments_summarized_at")
    .eq("connection_id", conn.id)
    .maybeSingle();
  if (readError) throw new Error(`Reading the comment summary: ${readError.message}`);

  // The words count too: an edited comment is a different thing to summarize.
  const summaryKey = createHash("sha256")
    .update(JSON.stringify(comments.map((c) => [c.remoteCommentId, c.text]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))))
    .digest("hex");
  let summary: Record<string, unknown> = {};
  if (comments.length < COMMENTS_MIN_FOR_SUMMARY) {
    // Too few left to describe, so an old summary would describe comments that are gone.
    // The time of the last summary stays, so comments coming back cannot buy a second one within the day.
    summary = { comments_summary: null, comments_summary_key: null };
  } else if (
    aiWritingEnabled() &&
    commentsSummaryDue(
      {
        count: comments.length,
        key: summaryKey,
        summaryKey: (current?.comments_summary_key as string | null | undefined) ?? null,
        summarizedAt: (current?.comments_summarized_at as string | null | undefined) ?? null,
      },
      startedAt,
    ) &&
    (await allowAi())
  ) {
    try {
      const result = await summarizeComments(
        NETWORK_LABELS[conn.network],
        comments.map((c) => ({ text: c.text, likes: c.likes ?? null, postTitle: (c.remotePostId && titles.get(c.remotePostId)) || null })),
      );
      if (result.ok) summary = { comments_summary: result.summary, comments_summary_key: summaryKey, comments_summarized_at: new Date().toISOString() };
      else console.error(`Summarizing comments for connection ${conn.id} gave nothing usable: ${result.reason}`);
    } catch (error) {
      console.error(`Summarizing comments for connection ${conn.id} failed`, error);
    }
  }

  const { error: saveError } = await admin
    .from("connection_stats")
    .update({ comments_read_at: new Date().toISOString(), ...summary })
    .eq("connection_id", conn.id);
  if (saveError) throw new Error(`Saving the comment summary: ${saveError.message}`);
}

async function syncConnection(
  admin: AdminClient,
  key: CryptoKey,
  workspaceId: string,
  conn: ConnectionRow,
  adapter: PublisherAdapter,
  allowAi: AiAllowance,
) {
  const stored = await loadTokens(admin, key, conn.id, conn.scopes);
  if (!stored) throw new Error("no tokens");
  const tokens = await freshTokens(admin, key, adapter, conn.id, stored);
  const account: ConnectedAccount = { network: conn.network, kind: conn.account_kind, remoteId: conn.remote_id, displayName: conn.display_name };

  const startedAt = new Date();
  const posts = await adapter.listRecentPosts!({ tokens }, account, STATS_POST_LIMIT);
  // The follower count is a nice-to-have: without it the posts are still worth saving.
  const followers = await adapter.fetchAccountMetrics({ tokens }, account).then(
    (m) => m.followers ?? null,
    (error: unknown) => {
      console.error(`Reading followers for connection ${conn.id} failed`, error);
      return undefined;
    },
  );

  if (posts.length > 0) {
    const { error } = await admin.from("network_posts").upsert(
      posts.map((p) => ({
        workspace_id: workspaceId,
        connection_id: conn.id,
        network: conn.network,
        remote_id: p.remotePostId.slice(0, 200),
        title: p.title?.slice(0, 500) ?? null,
        url: https(p.url, 2000),
        thumbnail_url: https(p.thumbnailUrl, 2000),
        published_at: p.publishedAt?.toISOString() ?? null,
        views: p.metrics.views ?? null,
        likes: p.metrics.likes ?? null,
        comments: p.metrics.comments ?? null,
        shares: p.metrics.shares ?? null,
        fetched_at: startedAt.toISOString(),
      })),
      { onConflict: "connection_id,remote_id" },
    );
    if (error) throw new Error(`Saving post numbers: ${error.message}`);
  }
  // Whatever the network no longer lists (deleted, made private, or older than the newest we keep) goes.
  const { error: pruneError } = await admin.from("network_posts").delete().eq("connection_id", conn.id).lt("fetched_at", startedAt.toISOString());
  if (pruneError) throw new Error(`Removing old post numbers: ${pruneError.message}`);

  const { error: statsError } = await admin
    .from("connection_stats")
    .update({ synced_at: new Date().toISOString(), error: null, ...(followers !== undefined ? { followers } : {}) })
    .eq("connection_id", conn.id);
  if (statsError) throw new Error(`Saving account numbers: ${statsError.message}`);

  // Comments are an extra: the numbers above are already saved, so a failure here is only logged.
  if (commentsAccess(conn.network, conn.scopes ?? []) === "yes") {
    const titles = new Map(posts.flatMap((p) => (p.title ? [[p.remotePostId, p.title] as const] : [])));
    await syncComments(admin, workspaceId, conn, adapter, tokens, account, titles, allowAi).catch((error: unknown) => {
      console.error(`Reading comments for connection ${conn.id} failed`, error);
    });
  }
}

/**
 * Takes the turn to read one account, or returns false when another request
 * took it first. The database decides in one statement, so two tabs opening
 * the page together cannot both ask the network. The try is recorded before
 * the network is asked, so a slow or failing read still counts.
 */
async function claim(admin: AdminClient, workspaceId: string, connectionId: string, hasRow: boolean, now: Date): Promise<boolean> {
  if (!hasRow) {
    const { error } = await admin
      .from("connection_stats")
      .insert({ connection_id: connectionId, workspace_id: workspaceId, attempted_at: now.toISOString() });
    if (!error) return true;
    // 23505: another request made the row a moment ago, so it has the turn.
    if (error.code === "23505") return false;
    throw new Error(`Recording the try: ${error.message}`);
  }
  const { data, error } = await admin
    .from("connection_stats")
    .update({ attempted_at: now.toISOString() })
    .eq("connection_id", connectionId)
    .lte("attempted_at", new Date(now.getTime() - STATS_MIN_GAP_MS).toISOString())
    .select("connection_id");
  if (error) throw new Error(`Recording the try: ${error.message}`);
  return (data ?? []).length > 0;
}

export interface SyncSummary {
  updated: number;
  failed: number;
  /** Accounts read too recently to ask the network again yet. */
  waiting: number;
}

/**
 * Reads fresh numbers from the networks for every account in the workspace
 * that allows it. Uses the service role (the tokens are not readable by
 * clients), so the caller must already have checked that the user belongs to
 * this workspace.
 */
export async function syncStats(workspaceId: string, options: { ai?: boolean } = {}): Promise<SyncSummary> {
  const admin = createAdminClient();
  const [connections, stats] = await Promise.all([
    admin
      .from("social_connections")
      .select("id, network, account_kind, remote_id, display_name, scopes")
      .eq("workspace_id", workspaceId)
      .eq("status", "active"),
    admin.from("connection_stats").select("connection_id, attempted_at").eq("workspace_id", workspaceId),
  ]);
  if (connections.error) throw new Error(`Loading connections: ${connections.error.message}`);
  if (stats.error) throw new Error(`Loading account numbers: ${stats.error.message}`);
  const attempted = new Map((stats.data ?? []).map((s) => [s.connection_id as string, s.attempted_at as string | null]));

  // Counted with caption drafts, as the signed-in member: one shared daily allowance of AI requests per workspace.
  const allowAi: AiAllowance = async () => {
    // The scheduled job has no signed-in member to count the request against.
    if (options.ai === false) return false;
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("record_ai_request", { p_workspace_id: workspaceId, p_kind: "caption", p_daily_limit: AI_DAILY_LIMIT });
    if (error) console.error("Recording AI usage failed", error);
    return !error && data === true;
  };

  const summary: SyncSummary = { updated: 0, failed: 0, waiting: 0 };
  let key: CryptoKey | undefined;
  for (const conn of (connections.data ?? []) as ConnectionRow[]) {
    const adapter = getAdapter(conn.network);
    if (!adapter?.listRecentPosts) continue;
    const now = new Date();
    if (!syncAllowed(attempted.get(conn.id) ?? null, now)) {
      summary.waiting += 1;
      continue;
    }
    if (!(await claim(admin, workspaceId, conn.id, attempted.has(conn.id), now))) {
      summary.waiting += 1;
      continue;
    }

    try {
      key ??= await tokenKey();
      await syncConnection(admin, key, workspaceId, conn, adapter, allowAi);
      summary.updated += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(`Reading numbers for connection ${conn.id} failed`, error);
      const code = isPublisherError(error) ? error.code : error instanceof Error && error.message === "no tokens" ? "auth_expired" : "unknown";
      await admin.from("connection_stats").update({ error: statsErrorText(code, NETWORK_LABELS[conn.network]) }).eq("connection_id", conn.id);
    }
  }
  return summary;
}
