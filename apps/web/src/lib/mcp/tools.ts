import "server-only";
import { z } from "zod";
import { isSocialNetwork } from "@hypervivid/core";
import { CAPABILITIES } from "@hypervivid/publishers";
import { saveNewPost } from "@/lib/post-save";
import { site } from "../site";
import type { McpSession } from "./auth";
import type { ServerInfo, Tool, ToolResult } from "./protocol";

/**
 * What an AI assistant can do in Amplivid: see the connected accounts, see
 * recent posts, and add a post. Nothing here deletes or changes an existing
 * post, and every write goes through the same checks as the composer.
 */

export const SERVER: ServerInfo = {
  name: "amplivid",
  title: "Amplivid",
  version: "1.0.0",
  instructions:
    "Amplivid schedules and publishes social media posts for the person who connected it. " +
    "Call list_accounts first: create_post needs account ids from it. " +
    "Post now or schedule only when the person clearly asked for that; when unsure, save a draft and say so. " +
    "TikTok, YouTube and Instagram need a video or image, which can only be added in Amplivid itself, so save posts for those accounts as drafts. " +
    "Times must carry a UTC offset; list_accounts gives the person's time zone.",
};

/** The most posts the connector will add to one workspace in a day. Stops a runaway assistant. */
export const DAILY_POST_LIMIT = 40;
const CAPTION_PREVIEW = 280;

function schema(shape: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(shape, { target: "draft-7" }) as Record<string, unknown>;
}

function invalid(error: z.ZodError): ToolResult {
  const issue = error.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  return { failed: true, text: `Those arguments can't be used. ${where}${issue?.message ?? "Check them and try again."}` };
}

const noArgs = z.object({});

const listAccounts: Tool<McpSession> = {
  name: "list_accounts",
  title: "List connected accounts",
  description:
    "Lists the social accounts connected to Amplivid, with the id create_post needs, the network, whether the account needs a video or image, " +
    "whether it has posting times (needed for when=queue), the client it belongs to (one post can only go to accounts of the same client, or to accounts with no client), and the person's time zone.",
  inputSchema: schema(noArgs),
  readOnly: true,
  async run(_args, { supabase, workspace }) {
    const [connections, slots, clients] = await Promise.all([
      supabase
        .from("social_connections")
        .select("id, network, display_name, handle, status, brand_id")
        .eq("workspace_id", workspace.id)
        .order("network")
        .order("display_name"),
      supabase.from("posting_slots").select("connection_id").eq("workspace_id", workspace.id),
      supabase.from("brands").select("id, name").eq("workspace_id", workspace.id).is("archived_at", null),
    ]);
    if (connections.error || slots.error || clients.error) return { failed: true, text: "Amplivid could not load the connected accounts. Try again." };
    const withTimes = new Set((slots.data ?? []).map((s) => s.connection_id as string));
    const clientNames = new Map((clients.data ?? []).map((c) => [c.id as string, c.name as string]));
    const accounts = (connections.data ?? []).map((c) => {
      const caps = isSocialNetwork(c.network) ? CAPABILITIES[c.network] : null;
      return {
        id: c.id as string,
        network: c.network as string,
        name: c.display_name as string,
        handle: (c.handle as string | null) ?? null,
        client: clientNames.get(c.brand_id as string) ?? null,
        needs_reconnect: c.status !== "active",
        needs_media: caps?.requiresMedia ?? false,
        has_posting_times: withTimes.has(c.id as string),
      };
    });
    const data = { time_zone: workspace.timeZone ?? "UTC", accounts };
    if (accounts.length === 0) {
      return { text: `No social accounts are connected yet. The person can connect one at ${site.url}/accounts.`, data };
    }
    return { text: JSON.stringify(data, null, 2), data };
  },
};

const listPostsArgs = z.object({
  status: z.enum(["draft", "scheduled"]).optional().describe("Only drafts, or only posts with a time. Leave out for both."),
  limit: z.number().int().min(1).max(25).optional().describe("How many posts to return. Default 10."),
});

const listPosts: Tool<McpSession> = {
  name: "list_posts",
  title: "List recent posts",
  description:
    "Lists recent posts in Amplivid, newest first: drafts, scheduled posts and posts that went out, with each account's result and the link to the published post.",
  inputSchema: schema(listPostsArgs),
  readOnly: true,
  async run(args, { supabase, workspace }) {
    const parsed = listPostsArgs.safeParse(args);
    if (!parsed.success) return invalid(parsed.error);
    let query = supabase
      .from("posts")
      .select(
        "id, caption, title, status, publish_at, created_at, post_media (id), post_targets (network, status, last_error, remote_url, published_at, social_connections (display_name))",
      )
      .eq("workspace_id", workspace.id)
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .limit(parsed.data.limit ?? 10);
    if (parsed.data.status) query = query.eq("status", parsed.data.status);
    const { data: rows, error } = await query;
    if (error) return { failed: true, text: "Amplivid could not load the posts. Try again." };
    const posts = (rows ?? []).map((p) => {
      const caption = p.caption as string;
      return {
        id: p.id as string,
        title: (p.title as string | null) ?? null,
        caption: caption.length > CAPTION_PREVIEW ? `${caption.slice(0, CAPTION_PREVIEW)}…` : caption,
        status: p.status as string,
        publish_at: (p.publish_at as string | null) ?? null,
        created_at: p.created_at as string,
        media_count: (p.post_media as unknown[] | null)?.length ?? 0,
        edit_url: `${site.url}/posts/${p.id as string}/edit`,
        accounts: ((p.post_targets ?? []) as Record<string, unknown>[]).map((t) => ({
          network: t.network as string,
          name: (t.social_connections as { display_name: string } | null)?.display_name ?? null,
          status: t.status as string,
          published_url: (t.remote_url as string | null) ?? null,
          published_at: (t.published_at as string | null) ?? null,
          error: (t.last_error as string | null) ?? null,
        })),
      };
    });
    const data = { posts };
    return { text: posts.length ? JSON.stringify(data, null, 2) : "There are no posts yet.", data };
  },
};

const createPostArgs = z.object({
  caption: z.string().trim().min(1).max(70000).describe("The text of the post, exactly as it should appear."),
  title: z.string().trim().max(300).optional().describe("A title, for networks that show one (YouTube). Optional."),
  account_ids: z
    .array(z.uuid())
    .max(20)
    .describe("Ids from list_accounts of the accounts to post to. May be empty for a draft."),
  when: z
    .enum(["draft", "queue", "schedule", "now"])
    .describe(
      "draft: save it for the person to review in Amplivid (the safe choice). queue: the next open posting time of those accounts. " +
        "schedule: at schedule_at. now: publish right away.",
    ),
  schedule_at: z
    .iso.datetime({ offset: true })
    .optional()
    .describe("When to publish, with a UTC offset, such as 2027-01-15T09:00:00-05:00. Required when when=schedule."),
  visibility: z.enum(["public", "private"]).optional().describe("Who can see the post on the network. Default public."),
});

const createPost: Tool<McpSession> = {
  name: "create_post",
  title: "Create a post",
  description:
    "Adds a text post to Amplivid as a draft, in the queue, at a set time, or published now. Publishing reaches real audiences and cannot be taken back from here, " +
    "so use queue, schedule or now only when the person asked for it. TikTok, YouTube and Instagram accounts need a video or image and can only be saved as a draft from here.",
  inputSchema: schema(createPostArgs),
  readOnly: false,
  async run(args, { supabase, workspace }) {
    const parsed = createPostArgs.safeParse(args);
    if (!parsed.success) return invalid(parsed.error);
    const input = parsed.data;
    if (input.when === "schedule" && !input.schedule_at) {
      return { failed: true, text: "Give schedule_at (a time with a UTC offset) when when is schedule." };
    }
    if (input.when !== "schedule" && input.schedule_at) {
      return { failed: true, text: "schedule_at only goes with when=schedule. Leave it out, or set when to schedule." };
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error: countError } = await supabase
      .from("posts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id)
      .gte("created_at", since);
    if (countError) return { failed: true, text: "Amplivid could not check today's posts. Try again." };
    if ((count ?? 0) >= DAILY_POST_LIMIT) {
      return {
        failed: true,
        text: `This workspace already got ${DAILY_POST_LIMIT} new posts in the last 24 hours, the most an assistant may add. The person can still add posts in Amplivid itself.`,
      };
    }

    const result = await saveNewPost(supabase, workspace.id, {
      caption: input.caption,
      title: input.title || undefined,
      visibility: input.visibility ?? "public",
      connectionIds: input.account_ids,
      media: [],
      when:
        input.when === "schedule"
          ? { mode: "schedule", at: input.schedule_at! }
          : { mode: input.when },
    });
    if (!result.ok) {
      return { failed: true, text: [result.error, ...(result.issues ?? []).map((issue) => `- ${issue}`)].join("\n") };
    }

    const { data: saved } = await supabase.from("posts").select("status, publish_at").eq("id", result.postId).maybeSingle();
    const publishAt = (saved?.publish_at as string | null | undefined) ?? null;
    const editUrl = `${site.url}/posts/${result.postId}/edit`;
    const data = { post_id: result.postId, status: (saved?.status as string | undefined) ?? input.when, publish_at: publishAt, edit_url: editUrl };
    const text =
      input.when === "draft"
        ? `Saved as a draft. The person can review it, add a video or image, and post it at ${editUrl}.`
        : input.when === "now"
          ? `The post is going out now. Call list_posts in a minute to see each account's result.`
          : `The post is scheduled${publishAt ? ` for ${publishAt} (UTC)` : ""}. It can be changed until then at ${editUrl}.`;
    return { text, data };
  },
};

export const TOOLS: readonly Tool<McpSession>[] = [listAccounts, listPosts, createPost];
