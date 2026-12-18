import "server-only";
import { isPublisherError, type FoundPost } from "@hypervivid/publishers";
import { cleanInsights } from "@/lib/ai/research";
import { aiWritingEnabled, writeResearchInsights, writeSearchTerms } from "@/lib/ai/claude";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { loadTokens } from "@/lib/publishing/store";
import { freshTokens } from "@/lib/stats-data";
import { createAdminClient, type AdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  cleanQueries,
  RESEARCH_GAP_MS,
  RESEARCH_KEEP_DAYS,
  RESEARCH_MIN_FOR_INSIGHTS,
  RESEARCH_PER_QUERY,
  RESEARCH_RETRY_MS,
  RESEARCH_WINDOW_DAYS,
  RESEARCH_WORKSPACE_DAILY,
  researchAllowed,
  researchErrorText,
  topPosts,
  type CompetitorPost,
  type ResearchState,
} from "./research";

const DAY_MS = 86_400_000;
/** Google counts a project's YouTube quota by the Pacific day. */
const YOUTUBE_DAY = "America/Los_Angeles";

const count = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** How many YouTube searches the whole app may use in a day. Google's default allowance is 100; the rest is headroom. */
function searchDailyLimit(): number {
  const set = Number(process.env.YOUTUBE_SEARCH_DAILY_LIMIT);
  return Number.isInteger(set) && set >= 0 ? set : 90;
}

/** A campaign's saved research. Read through RLS. */
export async function loadResearch(workspaceId: string, campaignId: string): Promise<{ state: ResearchState | null; posts: CompetitorPost[] }> {
  const supabase = await createClient();
  const [state, posts] = await Promise.all([
    supabase
      .from("campaign_research")
      .select("topic, queries, attempted_at, researched_at, error, insights")
      .eq("workspace_id", workspaceId)
      .eq("campaign_id", campaignId)
      .maybeSingle(),
    supabase
      .from("competitor_posts")
      .select("id, title, url, published_at, views, likes, comments, author_remote_id, author_name, author_followers")
      .eq("workspace_id", workspaceId)
      .eq("campaign_id", campaignId)
      .gte("fetched_at", new Date(Date.now() - RESEARCH_KEEP_DAYS * DAY_MS).toISOString()),
  ]);
  if (state.error) throw new Error(`Could not load the research: ${state.error.message}`);
  if (posts.error) throw new Error(`Could not load competitor posts: ${posts.error.message}`);
  return {
    state: state.data
      ? {
          topic: state.data.topic as string,
          queries: (state.data.queries as string[] | null) ?? [],
          attemptedAt: state.data.attempted_at as string,
          researchedAt: state.data.researched_at as string | null,
          error: state.data.error as string | null,
          insights: cleanInsights(state.data.insights),
        }
      : null,
    posts: (posts.data ?? []).map((p) => ({
      id: p.id as string,
      title: p.title as string | null,
      url: p.url as string | null,
      publishedAt: p.published_at as string | null,
      views: count(p.views),
      likes: count(p.likes),
      comments: count(p.comments),
      authorId: p.author_remote_id as string,
      authorName: p.author_name as string | null,
      authorFollowers: count(p.author_followers),
    })),
  };
}

/** True when the workspace has an account whose network can be searched. */
export async function researchReady(workspaceId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_connections").select("network").eq("workspace_id", workspaceId).eq("status", "active");
  if (error) throw new Error(`Could not load connections: ${error.message}`);
  return (data ?? []).some((c) => typeof getAdapter(c.network)?.searchPosts === "function");
}

/**
 * Takes the turn to research a campaign, or returns false when it ran too
 * recently or another request took it first. One statement decides, so two
 * clicks cannot both spend searches.
 */
async function claim(admin: AdminClient, workspaceId: string, campaignId: string, topic: string, hasRow: boolean, now: Date): Promise<boolean> {
  if (!hasRow) {
    const { error } = await admin
      .from("campaign_research")
      .insert({ campaign_id: campaignId, workspace_id: workspaceId, topic, attempted_at: now.toISOString() });
    if (!error) return true;
    if (error.code === "23505") return false;
    throw new Error(`Recording the try: ${error.message}`);
  }
  const { data, error } = await admin
    .from("campaign_research")
    .update({ attempted_at: now.toISOString(), topic })
    .eq("campaign_id", campaignId)
    .eq("workspace_id", workspaceId)
    .lte("attempted_at", new Date(now.getTime() - RESEARCH_RETRY_MS).toISOString())
    .select("campaign_id");
  if (error) throw new Error(`Recording the try: ${error.message}`);
  return (data ?? []).length > 0;
}

const https = (value: string | undefined, max: number) => (value && value.startsWith("https://") && value.length <= max ? value : null);

export type ResearchResult = { ok: true; found: number } | { ok: false; reason: "no_account" | "waiting" | "failed"; error: string };

export interface ResearchCampaign {
  id: string;
  name: string;
  goal: string;
}

/**
 * Finds other creators' most viewed recent posts on the campaign's subject and
 * saves them. Uses the service role (tokens and writes are closed to clients),
 * so the caller must already have checked that the user belongs to this
 * workspace and that the campaign is in it. `allowAi` counts one AI request
 * against the workspace's daily allowance and says whether it may run.
 */
export async function runResearch(
  workspaceId: string,
  campaign: ResearchCampaign,
  topic: string,
  allowAi: () => Promise<boolean>,
): Promise<ResearchResult> {
  const admin = createAdminClient();
  const [connections, existing] = await Promise.all([
    admin
      .from("social_connections")
      .select("id, network, account_kind, remote_id, display_name, scopes")
      .eq("workspace_id", workspaceId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
    admin.from("campaign_research").select("topic, attempted_at, researched_at").eq("workspace_id", workspaceId).eq("campaign_id", campaign.id).maybeSingle(),
  ]);
  if (connections.error) throw new Error(`Loading connections: ${connections.error.message}`);
  if (existing.error) throw new Error(`Loading the research: ${existing.error.message}`);

  const conn = (connections.data ?? []).find((c) => typeof getAdapter(c.network)?.searchPosts === "function");
  const adapter = conn ? getAdapter(conn.network) : undefined;
  if (!conn || !adapter?.searchPosts) {
    return { ok: false, reason: "no_account", error: "Connect a YouTube account first. Amplivid searches YouTube through your own connection." };
  }

  const now = new Date();
  const last = existing.data
    ? { topic: existing.data.topic as string, attemptedAt: existing.data.attempted_at as string, researchedAt: existing.data.researched_at as string | null }
    : null;
  if (!researchAllowed(last, topic, now) || !(await claim(admin, workspaceId, campaign.id, topic, last !== null, now))) {
    const sameSubject = last?.researchedAt && now.getTime() - new Date(last.researchedAt).getTime() < RESEARCH_GAP_MS;
    return {
      ok: false,
      reason: "waiting",
      error: sameSubject
        ? "This was looked up in the last day. Try again tomorrow, or change what the campaign is about to look now."
        : "A look was started a moment ago. Give it a couple of minutes.",
    };
  }

  const fail = async (code: string): Promise<ResearchResult> => {
    const error = researchErrorText(code);
    await admin.from("campaign_research").update({ error }).eq("campaign_id", campaign.id);
    return { ok: false, reason: "failed", error };
  };

  try {
    const brief = { name: campaign.name, goal: campaign.goal, topic };
    let suggested: string[] = [];
    if (aiWritingEnabled() && (await allowAi())) {
      suggested = await writeSearchTerms(brief).catch((error: unknown) => {
        console.error(`Writing search terms for campaign ${campaign.id} failed`, error);
        return [];
      });
    }
    let queries = cleanQueries(suggested, topic);
    if (queries.length === 0) return await fail("unknown");

    // The creator's own daily share first, then the app's allowance. Short of either, one search is better than none.
    const take = async (api: string, limit: number, zone: string): Promise<number> => {
      for (const cost of [queries.length, 1]) {
        const { data, error } = await admin.rpc("claim_api_quota", { p_api: api, p_cost: cost, p_daily_limit: limit, p_time_zone: zone });
        if (error) throw new Error(`Counting searches: ${error.message}`);
        if (data) return cost;
        if (cost === 1) break;
      }
      return 0;
    };
    const mine = await take(`yt-search:${workspaceId}`, RESEARCH_WORKSPACE_DAILY, YOUTUBE_DAY);
    if (mine === 0) return await fail("workspace_quota");
    queries = queries.slice(0, mine);
    const shared = await take("youtube-search", searchDailyLimit(), YOUTUBE_DAY);
    if (shared === 0) return await fail("quota");
    queries = queries.slice(0, shared);

    const key = await tokenKey();
    const stored = await loadTokens(admin, key, conn.id as string, (conn.scopes as string[] | null) ?? []);
    if (!stored) return await fail("auth_expired");
    const tokens = await freshTokens(admin, key, adapter, conn.id as string, stored);

    const startedAt = new Date();
    const publishedAfter = new Date(startedAt.getTime() - RESEARCH_WINDOW_DAYS * DAY_MS);
    const found = new Map<string, FoundPost>();
    for (const terms of queries) {
      for (const post of await adapter.searchPosts({ tokens }, { terms, publishedAfter, limit: RESEARCH_PER_QUERY })) {
        // The creator's own channel is not a competitor.
        if (post.authorId !== conn.remote_id && !found.has(post.remotePostId)) found.set(post.remotePostId, post);
      }
    }

    if (found.size > 0) {
      const { error } = await admin.from("competitor_posts").upsert(
        [...found.values()].map((p) => ({
          workspace_id: workspaceId,
          campaign_id: campaign.id,
          network: conn.network as string,
          remote_id: p.remotePostId.slice(0, 200),
          title: p.title?.slice(0, 500) ?? null,
          url: https(p.url, 2000),
          published_at: p.publishedAt?.toISOString() ?? null,
          views: p.metrics.views ?? null,
          likes: p.metrics.likes ?? null,
          comments: p.metrics.comments ?? null,
          author_remote_id: p.authorId.slice(0, 200),
          author_name: p.authorName?.slice(0, 200) ?? null,
          author_followers: p.authorFollowers ?? null,
          fetched_at: startedAt.toISOString(),
        })),
        { onConflict: "campaign_id,network,remote_id" },
      );
      if (error) throw new Error(`Saving competitor posts: ${error.message}`);
    }
    // This look replaces the last one, and nothing in the workspace is kept past what YouTube allows.
    const { error: pruneError } = await admin.from("competitor_posts").delete().eq("campaign_id", campaign.id).lt("fetched_at", startedAt.toISOString());
    if (pruneError) throw new Error(`Removing the last look: ${pruneError.message}`);
    const { error: oldError } = await admin
      .from("competitor_posts")
      .delete()
      .eq("workspace_id", workspaceId)
      .lt("fetched_at", new Date(startedAt.getTime() - RESEARCH_KEEP_DAYS * DAY_MS).toISOString());
    if (oldError) throw new Error(`Removing old posts: ${oldError.message}`);

    const posts: CompetitorPost[] = [...found.values()].map((p) => ({
      id: p.remotePostId,
      title: p.title ?? null,
      url: p.url ?? null,
      publishedAt: p.publishedAt?.toISOString() ?? null,
      views: p.metrics.views ?? null,
      likes: p.metrics.likes ?? null,
      comments: p.metrics.comments ?? null,
      authorId: p.authorId,
      authorName: p.authorName ?? null,
      authorFollowers: p.authorFollowers ?? null,
    }));
    let insights = null;
    if (posts.length >= RESEARCH_MIN_FOR_INSIGHTS && aiWritingEnabled() && (await allowAi())) {
      // The posts are saved either way: the AI's reading of them is an extra.
      insights = await writeResearchInsights(brief, topPosts(posts, 40)).catch((error: unknown) => {
        console.error(`Reading competitor posts for campaign ${campaign.id} failed`, error);
        return null;
      });
    }

    const { error: saveError } = await admin
      .from("campaign_research")
      .update({ researched_at: new Date().toISOString(), queries, error: null, insights })
      .eq("campaign_id", campaign.id);
    if (saveError) throw new Error(`Saving the research: ${saveError.message}`);
    return { ok: true, found: posts.length };
  } catch (error) {
    console.error(`Researching campaign ${campaign.id} failed`, error);
    return await fail(isPublisherError(error) ? error.code : "unknown");
  }
}
