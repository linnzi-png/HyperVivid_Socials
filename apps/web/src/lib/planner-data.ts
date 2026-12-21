import "server-only";
import { createClient } from "@/lib/supabase/server";
import { postState } from "@/lib/planner";
import type { TargetStatus } from "@/lib/posts";

export interface CampaignView {
  id: string;
  name: string;
  goal: string;
  /** YYYY-MM-DD, inclusive. */
  startsOn: string;
  endsOn: string;
  color: string | null;
  /** The web address the campaign sends people to, as a full https address. */
  link: string | null;
  archived: boolean;
}

export interface IdeaView {
  id: string;
  title: string;
  notes: string;
  status: "open" | "used" | "dropped";
  campaignId: string | null;
  postId: string | null;
  createdAt: string;
}

/** A post as the planner shows it: where it sits on the calendar and how it went. */
export interface PlannerPost {
  id: string;
  label: string;
  /** When it is planned for, or went out. Null for a draft with no time. */
  at: string | null;
  state: ReturnType<typeof postState>;
  /** When its first account finished publishing. */
  publishedAt: string | null;
  campaignId: string | null;
}

const CAMPAIGN_COLUMNS = "id, name, goal, starts_on, ends_on, color, link, archived_at";

function toCampaign(row: Record<string, unknown>): CampaignView {
  return {
    id: row.id as string,
    name: row.name as string,
    goal: row.goal as string,
    startsOn: row.starts_on as string,
    endsOn: row.ends_on as string,
    color: row.color as string | null,
    link: row.link as string | null,
    archived: row.archived_at != null,
  };
}

/** The workspace's campaigns, soonest first. RLS limits this to the caller's workspaces. */
export async function listCampaigns(workspaceId: string, { includeArchived = false } = {}): Promise<CampaignView[]> {
  const supabase = await createClient();
  let query = supabase.from("campaigns").select(CAMPAIGN_COLUMNS).eq("workspace_id", workspaceId).order("starts_on").order("name");
  if (!includeArchived) query = query.is("archived_at", null);
  const { data, error } = await query;
  if (error) throw new Error(`Could not load campaigns: ${error.message}`);
  return (data ?? []).map(toCampaign);
}

export async function getCampaign(workspaceId: string, campaignId: string): Promise<CampaignView | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("campaigns")
    .select(CAMPAIGN_COLUMNS)
    .eq("workspace_id", workspaceId)
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the campaign: ${error.message}`);
  return data ? toCampaign(data) : null;
}

function toIdea(row: Record<string, unknown>): IdeaView {
  return {
    id: row.id as string,
    title: row.title as string,
    notes: row.notes as string,
    status: row.status as IdeaView["status"],
    campaignId: row.campaign_id as string | null,
    postId: row.post_id as string | null,
    createdAt: row.created_at as string,
  };
}

const IDEA_COLUMNS = "id, title, notes, status, campaign_id, post_id, created_at";

/** Ideas, newest first. Dropped ideas are left out unless asked for. */
export async function listIdeas(
  workspaceId: string,
  { campaignId, status, limit = 200 }: { campaignId?: string; status?: IdeaView["status"]; limit?: number } = {},
): Promise<IdeaView[]> {
  const supabase = await createClient();
  let query = supabase
    .from("content_ideas")
    .select(IDEA_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  query = status ? query.eq("status", status) : query.neq("status", "dropped");
  if (campaignId) query = query.eq("campaign_id", campaignId);
  const { data, error } = await query;
  if (error) throw new Error(`Could not load ideas: ${error.message}`);
  return (data ?? []).map(toIdea);
}

export async function getIdea(workspaceId: string, ideaId: string): Promise<IdeaView | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("content_ideas")
    .select(IDEA_COLUMNS)
    .eq("workspace_id", workspaceId)
    .eq("id", ideaId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the idea: ${error.message}`);
  return data ? toIdea(data) : null;
}

/** How far back the planner looks: enough for half a year of weekly streaks. */
const HISTORY_DAYS = 27 * 7;
const PAGE = 1000;
/** A ceiling on one page load; newest posts are read first, so anything cut is the oldest. */
const MAX_PAGES = 10;

/**
 * The posts the planner draws: everything planned or sent since `HISTORY_DAYS`
 * ago, plus drafts with no time. With `campaignId`, that campaign's posts only.
 */
export async function listPlannerPosts(workspaceId: string, { campaignId }: { campaignId?: string } = {}): Promise<PlannerPost[]> {
  const supabase = await createClient();
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString();
  // Read page by page: one request returns at most PAGE rows, and a cut-off
  // list would silently drop the newest posts from the calendar and the streak.
  const data = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let query = supabase
      .from("posts")
      .select("id, caption, title, status, publish_at, campaign_id, post_targets (status, published_at)")
      .eq("workspace_id", workspaceId)
      .or(`publish_at.gte.${since},publish_at.is.null`)
      .order("publish_at", { ascending: false, nullsFirst: true })
      .order("id", { ascending: true })
      .range(page * PAGE, (page + 1) * PAGE - 1);
    if (campaignId) query = query.eq("campaign_id", campaignId);
    const { data: rows, error } = await query;
    if (error) throw new Error(`Could not load your plan: ${error.message}`);
    data.push(...(rows ?? []));
    if ((rows ?? []).length < PAGE) break;
  }
  data.reverse();
  return data.map((p) => {
    const targets = (p.post_targets ?? []) as { status: TargetStatus; published_at: string | null }[];
    const published = targets.flatMap((t) => (t.published_at ? [t.published_at] : [])).sort();
    const text = (p.title || p.caption || "").trim();
    return {
      id: p.id as string,
      label: text ? (text.length > 60 ? `${text.slice(0, 59)}…` : text) : "No caption",
      at: p.publish_at as string | null,
      state: postState(p.status as string, targets.map((t) => t.status)),
      publishedAt: published[0] ?? null,
      campaignId: p.campaign_id as string | null,
    };
  });
}

export async function getWeeklyGoal(workspaceId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("workspaces").select("weekly_post_goal").eq("id", workspaceId).maybeSingle();
  if (error) throw new Error(`Could not load your posting goal: ${error.message}`);
  return (data?.weekly_post_goal as number | undefined) ?? 3;
}
