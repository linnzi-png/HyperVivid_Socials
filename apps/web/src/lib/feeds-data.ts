import "server-only";
import { isSocialNetwork, SOCIAL_NETWORKS, type SocialNetwork } from "@hypervivid/core";
import { CAPABILITIES } from "@hypervivid/publishers";
import { AI_DAILY_LIMIT, TONES, type Tone } from "./ai/captions";
import { aiWritingEnabled, writeShipped } from "./ai/claude";
import { fetchFeed } from "./feed-fetch";
import {
  describeItem, FEED_CHECK_MINUTES, itemLink, MAX_ITEMS_PER_CHECK, MAX_ITEMS_PER_DAY, newItems, plainPost, splitForQueue,
  type FeedItem, type FeedMode,
} from "./feeds";
import { createAdminClient, type AdminClient } from "./supabase/admin";
import { createClient } from "./supabase/server";

export interface FeedView {
  id: string;
  url: string;
  title: string | null;
  mode: FeedMode;
  tone: string;
  connectionIds: string[];
  campaignId: string | null;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** The newest entries that became posts, or failed to. */
  recent: { id: string; title: string | null; link: string | null; status: "working" | "drafted" | "failed"; postIds: string[]; error: string | null; createdAt: string }[];
}

/** The workspace's feeds with what each one last did. RLS limits this to the caller's workspaces. */
export async function listFeeds(workspaceId: string): Promise<FeedView[]> {
  const supabase = await createClient();
  const [feeds, items] = await Promise.all([
    supabase
      .from("content_feeds")
      .select("id, url, title, mode, tone, connection_ids, campaign_id, enabled, last_checked_at, last_error")
      .eq("workspace_id", workspaceId)
      .order("created_at"),
    supabase
      .from("feed_items")
      .select("id, feed_id, title, link, status, post_ids, error, created_at")
      .eq("workspace_id", workspaceId)
      .neq("status", "seen")
      .order("created_at", { ascending: false })
      .limit(40),
  ]);
  if (feeds.error) throw new Error(`Could not load feeds: ${feeds.error.message}`);
  if (items.error) throw new Error(`Could not load feed entries: ${items.error.message}`);
  return (feeds.data ?? []).map((f) => ({
    id: f.id as string,
    url: f.url as string,
    title: f.title as string | null,
    mode: f.mode as FeedMode,
    tone: f.tone as string,
    connectionIds: f.connection_ids as string[],
    campaignId: f.campaign_id as string | null,
    enabled: f.enabled as boolean,
    lastCheckedAt: f.last_checked_at as string | null,
    lastError: f.last_error as string | null,
    recent: (items.data ?? [])
      .filter((i) => i.feed_id === f.id)
      .slice(0, 5)
      .map((i) => ({
        id: i.id as string,
        title: i.title as string | null,
        link: i.link as string | null,
        status: i.status as "working" | "drafted" | "failed",
        postIds: i.post_ids as string[],
        error: i.error as string | null,
        createdAt: i.created_at as string,
      })),
  }));
}

function itemRow(feed: { id: string; workspace_id: string }, item: FeedItem, status: "seen" | "working") {
  return {
    feed_id: feed.id,
    workspace_id: feed.workspace_id,
    guid: item.guid,
    title: item.title.slice(0, 300) || null,
    link: item.link,
    published_at: item.publishedAt,
    status,
  };
}

/** Remembers everything already in a feed, so only entries published from now on become posts, then marks the feed ready. */
export async function rememberItems(feed: { id: string; workspace_id: string }, items: readonly FeedItem[]): Promise<void> {
  const admin = createAdminClient();
  if (items.length > 0) {
    const { error } = await admin
      .from("feed_items")
      .upsert(items.map((item) => itemRow(feed, item, "seen")), { onConflict: "feed_id,guid", ignoreDuplicates: true });
    if (error) throw new Error(`Could not remember the feed's entries: ${error.message}`);
  }
  // Only now may a check turn this feed's entries into posts.
  const { error: primeError } = await admin.from("content_feeds").update({ primed: true }).eq("id", feed.id);
  if (primeError) throw new Error(`Could not mark the feed as ready: ${primeError.message}`);
}

interface FeedRow {
  id: string;
  workspace_id: string;
  url: string;
  mode: FeedMode;
  tone: string;
  connection_ids: string[];
  campaign_id: string | null;
  created_by: string | null;
  primed: boolean;
}

export interface FeedCheck {
  feedId: string;
  /** Entries that became posts in this check. */
  drafted: number;
  failed: number;
  /** New entries left for a later check because of the per-check or daily limit. */
  waiting: number;
  error: string | null;
}

/**
 * No entry is started after this long. One entry can take up to three AI tries
 * of a minute each, and the scheduled route stops at 300 seconds.
 */
const CHECK_BUDGET_MS = 100_000;
/** A claim older than this was left by a check that never finished. */
const STALE_CLAIM_MS = 15 * 60 * 1000;

type Written = Map<SocialNetwork, { caption: string; title: string }>;

/** A post per network for one entry: from the AI writer when it is on and today's allowance has room, the plain title and link otherwise. */
async function writePosts(admin: AdminClient, feed: FeedRow, item: FeedItem, networks: SocialNetwork[]): Promise<Written> {
  const written: Written = new Map(networks.map((n) => [n, plainPost(item, n)]));
  if (!aiWritingEnabled()) return written;
  try {
    const { data: allowed, error } = await admin.rpc("record_ai_request", {
      p_workspace_id: feed.workspace_id,
      p_kind: "caption",
      p_daily_limit: AI_DAILY_LIMIT,
    });
    if (error || !allowed) return written;
    const tone: Tone = (TONES as readonly string[]).includes(feed.tone) ? (feed.tone as Tone) : "friendly";
    const result = await writeShipped({ shipped: describeItem(item), link: itemLink(item), tone, networks });
    if (result.ok) for (const draft of result.drafts) written.set(draft.network, { caption: draft.caption, title: draft.title });
  } catch (cause) {
    console.error("AI writing for a feed entry failed; using the plain post", cause);
  }
  return written;
}

/** Saves an entry's posts, one per network (two when only some of its accounts can be queued). Returns the posts' ids. */
async function savePosts(
  admin: AdminClient,
  feed: FeedRow,
  written: Written,
  accounts: { id: string; network: SocialNetwork }[],
  queueable: ReadonlySet<string>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const network of SOCIAL_NETWORKS) {
    const post = written.get(network);
    const onNetwork = accounts.filter((a) => a.network === network);
    if (!post?.caption || onNetwork.length === 0) continue;
    const queueing = feed.mode === "queue" && !CAPABILITIES[network].requiresMedia;
    for (const group of splitForQueue(onNetwork, queueing, queueable)) {
      const { data, error } = await admin
        .from("posts")
        .insert({
          workspace_id: feed.workspace_id,
          caption: post.caption,
          title: post.title || null,
          format: "text",
          visibility: "public",
          campaign_id: feed.campaign_id,
          created_by: feed.created_by,
        })
        .select("id")
        .single();
      if (error || !data) throw new Error(`Could not save a post: ${error?.message ?? "no row"}`);
      const postId = data.id as string;
      const { error: targetError } = await admin
        .from("post_targets")
        .insert(group.targets.map((t) => ({ post_id: postId, connection_id: t.id })));
      if (targetError) {
        await admin.from("posts").delete().eq("id", postId);
        throw new Error(`Could not add accounts to a post: ${targetError.message}`);
      }
      ids.push(postId);
      if (group.queue) {
        const { error: queueError } = await admin.rpc("queue_post", { p_post_id: postId });
        if (queueError) console.error("Queueing a feed post failed; it stays a draft", queueError.message);
      }
    }
  }
  return ids;
}

/**
 * Checks one feed and turns its new entries into posts. Safe to run twice at
 * once: an entry is claimed by inserting its row, and the row's unique key
 * lets only one caller through.
 */
export async function checkFeed(admin: AdminClient, feed: FeedRow, deadline = Date.now() + CHECK_BUDGET_MS): Promise<FeedCheck> {
  const done = async (result: Omit<FeedCheck, "feedId">): Promise<FeedCheck> => {
    await admin.from("content_feeds").update({ last_error: result.error?.slice(0, 300) ?? null }).eq("id", feed.id);
    return { feedId: feed.id, ...result };
  };

  const fetched = await fetchFeed(feed.url);
  if (!fetched.ok) return done({ drafted: 0, failed: 0, waiting: 0, error: fetched.error });

  // A feed whose starting point was never saved (adding it was cut short, or
  // this check got in first) saves it now and posts nothing this time.
  if (!feed.primed) {
    await rememberItems(feed, fetched.feed.items);
    return done({ drafted: 0, failed: 0, waiting: 0, error: null });
  }

  // An entry left half done by a check that was cut off is closed, so it shows
  // as failed instead of working forever. It is not redone: some of its posts
  // may already be saved.
  const stale = new Date(Date.now() - STALE_CLAIM_MS).toISOString();
  const { error: staleError } = await admin
    .from("feed_items")
    .update({ status: "failed", error: "Making posts from this entry was interrupted. Check your drafts for it." })
    .eq("feed_id", feed.id)
    .eq("status", "working")
    .lt("created_at", stale);
  if (staleError) console.error("Closing interrupted feed entries failed", staleError.message);

  const guids = fetched.feed.items.map((i) => i.guid);
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [known, recent, connections] = await Promise.all([
    guids.length ? admin.from("feed_items").select("guid").eq("feed_id", feed.id).in("guid", guids) : { data: [], error: null },
    admin.from("feed_items").select("id", { count: "exact", head: true }).eq("feed_id", feed.id).neq("status", "seen").gte("created_at", dayAgo),
    admin.from("social_connections").select("id, network, status").eq("workspace_id", feed.workspace_id).in("id", feed.connection_ids),
  ]);
  if (known.error || recent.error || connections.error) {
    return done({ drafted: 0, failed: 0, waiting: 0, error: "Couldn't read what this feed has already posted. It will be tried again." });
  }

  const fresh = newItems(fetched.feed.items, new Set((known.data ?? []).map((r) => r.guid as string)));
  if (fresh.length === 0) return done({ drafted: 0, failed: 0, waiting: 0, error: null });

  const accounts = (connections.data ?? [])
    .filter((c) => c.status === "active" && isSocialNetwork(c.network))
    .map((c) => ({ id: c.id as string, network: c.network as SocialNetwork }));
  if (accounts.length === 0) {
    return done({ drafted: 0, failed: 0, waiting: fresh.length, error: "None of this feed's accounts is connected any more. Pick accounts again." });
  }
  const networks = SOCIAL_NETWORKS.filter((n) => accounts.some((a) => a.network === n));
  const { data: slots } = await admin.from("posting_slots").select("connection_id").in("connection_id", accounts.map((a) => a.id));
  const queueable = new Set((slots ?? []).map((s) => s.connection_id as string));

  const room = Math.max(0, Math.min(MAX_ITEMS_PER_CHECK, MAX_ITEMS_PER_DAY - (recent.count ?? 0)));
  let drafted = 0;
  let failed = 0;
  let reached = 0;
  for (const item of fresh.slice(0, room)) {
    // Writing one entry can take minutes when the AI is slow, so none is started late.
    if (Date.now() > deadline) break;
    reached++;
    // The claim: only the caller whose insert lands goes on to write posts for this entry.
    const { data: claimed, error: claimError } = await admin
      .from("feed_items")
      .upsert(itemRow(feed, item, "working"), { onConflict: "feed_id,guid", ignoreDuplicates: true })
      .select("id");
    if (claimError || !claimed?.length) continue;
    const itemId = claimed[0]!.id as string;
    try {
      const written = await writePosts(admin, feed, item, networks);
      const postIds = await savePosts(admin, feed, written, accounts, queueable);
      if (postIds.length === 0) throw new Error("nothing to post");
      await admin.from("feed_items").update({ status: "drafted", post_ids: postIds }).eq("id", itemId);
      drafted++;
    } catch (cause) {
      console.error("Turning a feed entry into posts failed", cause);
      await admin.from("feed_items").update({ status: "failed", error: "Couldn't make posts from this entry." }).eq("id", itemId);
      failed++;
    }
  }
  return done({ drafted, failed, waiting: Math.max(0, fresh.length - reached), error: null });
}

const FEED_COLUMNS = "id, workspace_id, url, mode, tone, connection_ids, campaign_id, created_by, primed";

/**
 * Takes a feed for checking if nobody checked it within `minSeconds`, by
 * moving its last-checked time forward in one conditional write. Null when
 * another caller got there first, or the feed is off or gone.
 */
export async function claimFeed(admin: AdminClient, feedId: string, minSeconds: number): Promise<FeedRow | null> {
  const cutoff = new Date(Date.now() - minSeconds * 1000).toISOString();
  const { data, error } = await admin
    .from("content_feeds")
    .update({ last_checked_at: new Date().toISOString() })
    .eq("id", feedId)
    .eq("enabled", true)
    .or(`last_checked_at.is.null,last_checked_at.lt.${cutoff}`)
    .select(FEED_COLUMNS);
  if (error) throw new Error(`Could not claim the feed: ${error.message}`);
  return (data?.[0] as FeedRow | undefined) ?? null;
}

/** One pass of the scheduled check: every feed that is on and due, a few at a time, within a time budget. */
export async function checkDueFeeds({ limit = 20, budgetMs = CHECK_BUDGET_MS } = {}): Promise<{ checked: number; drafted: number; failed: number; errors: number }> {
  const admin = createAdminClient();
  const started = Date.now();
  const cutoff = new Date(started - (FEED_CHECK_MINUTES - 5) * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("content_feeds")
    .select("id")
    .eq("enabled", true)
    .or(`last_checked_at.is.null,last_checked_at.lt.${cutoff}`)
    .order("last_checked_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  if (error) throw new Error(`Could not list due feeds: ${error.message}`);
  const summary = { checked: 0, drafted: 0, failed: 0, errors: 0 };
  for (const row of data ?? []) {
    if (Date.now() - started > budgetMs) break;
    try {
      const feed = await claimFeed(admin, row.id as string, (FEED_CHECK_MINUTES - 5) * 60);
      if (!feed) continue;
      const result = await checkFeed(admin, feed, started + budgetMs);
      summary.checked++;
      summary.drafted += result.drafted;
      summary.failed += result.failed;
      if (result.error) summary.errors++;
    } catch (cause) {
      console.error("Checking a feed failed", cause);
      summary.errors++;
    }
  }
  return summary;
}
