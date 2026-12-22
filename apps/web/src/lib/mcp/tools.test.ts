import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const saveNewPost = vi.fn();
vi.mock("@/lib/post-save", () => ({ saveNewPost: (...args: unknown[]) => saveNewPost(...args) }));

import type { McpSession } from "./auth";
import { DAILY_POST_LIMIT, SERVER, TOOLS } from "./tools";

/** A stand-in for the database client: each table answers with the rows given, whatever the filters. */
function fakeSupabase(tables: Record<string, { data?: unknown; count?: number; error?: { message: string } }>) {
  return {
    from(table: string) {
      const answer = { data: null, count: null, error: null, ...(tables[table] ?? { data: [] }) };
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "neq", "gte", "in", "is", "order", "limit"]) chain[method] = () => chain;
      chain.maybeSingle = async () => ({ ...answer, data: Array.isArray(answer.data) ? (answer.data[0] ?? null) : answer.data });
      chain.then = (resolve: (value: unknown) => unknown) => resolve(answer);
      return chain;
    },
  };
}

function session(tables: Parameters<typeof fakeSupabase>[0]): McpSession {
  return {
    supabase: fakeSupabase(tables) as unknown as McpSession["supabase"],
    userId: "user-1",
    workspace: { id: "ws-1", name: "Dana", timeZone: "America/Detroit" },
  };
}

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const ACCOUNT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => saveNewPost.mockReset());

describe("the connector's tools", () => {
  it("describe their arguments as JSON Schema objects", () => {
    for (const t of TOOLS) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(20);
    }
    expect(TOOLS.filter((t) => !t.readOnly).map((t) => t.name)).toEqual(["create_post"]);
    const create = tool("create_post").inputSchema as { required: string[]; properties: Record<string, unknown> };
    expect(create.required).toEqual(expect.arrayContaining(["caption", "account_ids", "when"]));
    expect(create.required).not.toContain("schedule_at");
  });

  it("puts the essentials in the first 512 characters of the guidance", () => {
    const start = SERVER.instructions.slice(0, 512);
    expect(start).toContain("list_accounts");
    expect(start).toContain("draft");
  });
});

describe("list_accounts", () => {
  it("says which accounts need media, which have posting times and whose client they are", async () => {
    const result = await tool("list_accounts").run(
      {},
      session({
        social_connections: {
          data: [
            { id: "a", network: "linkedin", display_name: "Dana", handle: null, status: "active", brand_id: "c1" },
            { id: "b", network: "tiktok", display_name: "dana.tt", handle: "dana.tt", status: "needs_reconnect", brand_id: null },
          ],
        },
        posting_slots: { data: [{ connection_id: "a" }] },
        brands: { data: [{ id: "c1", name: "Acme" }] },
      }),
    );
    expect(result.failed).toBeUndefined();
    expect(result.data).toEqual({
      time_zone: "America/Detroit",
      accounts: [
        { id: "a", network: "linkedin", name: "Dana", handle: null, client: "Acme", needs_reconnect: false, needs_media: false, has_posting_times: true },
        { id: "b", network: "tiktok", name: "dana.tt", handle: "dana.tt", client: null, needs_reconnect: true, needs_media: true, has_posting_times: false },
      ],
    });
  });

  it("fails plainly when the accounts cannot be read", async () => {
    const result = await tool("list_accounts").run({}, session({ social_connections: { error: { message: "boom" } } }));
    expect(result.failed).toBe(true);
    expect(result.text).not.toContain("boom");
  });
});

describe("list_posts", () => {
  it("shortens long captions and links each post", async () => {
    const result = await tool("list_posts").run(
      { limit: 5 },
      session({
        posts: {
          data: [
            {
              id: "p1",
              caption: "x".repeat(400),
              title: null,
              status: "scheduled",
              publish_at: "2027-01-02T10:00:00+00:00",
              created_at: "2027-01-01T10:00:00+00:00",
              post_media: [],
              post_targets: [
                { network: "linkedin", status: "published", last_error: null, remote_url: "https://l/1", published_at: "x", social_connections: { display_name: "Dana" } },
              ],
            },
          ],
        },
      }),
    );
    const posts = (result.data as { posts: Record<string, unknown>[] }).posts;
    expect((posts[0]!.caption as string).length).toBe(281);
    expect(posts[0]!.edit_url).toBe("https://amplivid.com/posts/p1/edit");
    expect(posts[0]!.accounts).toEqual([
      { network: "linkedin", name: "Dana", status: "published", published_url: "https://l/1", published_at: "x", error: null },
    ]);
  });

  it("refuses a limit that is out of range", async () => {
    const result = await tool("list_posts").run({ limit: 500 }, session({}));
    expect(result.failed).toBe(true);
  });
});

describe("create_post", () => {
  const ready = () => session({ posts: { count: 0, data: [{ status: "scheduled", publish_at: "2027-01-15T14:00:00+00:00" }] } });

  it("saves a draft through the same path as the composer, with no media", async () => {
    saveNewPost.mockResolvedValue({ ok: true, postId: "p9" });
    const s = ready();
    const result = await tool("create_post").run({ caption: " Hello ", account_ids: [ACCOUNT], when: "draft" }, s);
    expect(saveNewPost).toHaveBeenCalledWith(s.supabase, "ws-1", {
      caption: "Hello",
      title: undefined,
      visibility: "public",
      connectionIds: [ACCOUNT],
      media: [],
      when: { mode: "draft" },
    });
    expect(result.failed).toBeUndefined();
    expect(result.text).toContain("draft");
    expect((result.data as { post_id: string }).post_id).toBe("p9");
  });

  it("passes a schedule time on and reports when the post goes out", async () => {
    saveNewPost.mockResolvedValue({ ok: true, postId: "p9" });
    const result = await tool("create_post").run(
      { caption: "Hi", account_ids: [ACCOUNT], when: "schedule", schedule_at: "2027-01-15T09:00:00-05:00" },
      ready(),
    );
    expect(saveNewPost.mock.calls[0]![2].when).toEqual({ mode: "schedule", at: "2027-01-15T09:00:00-05:00" });
    expect(result.text).toContain("2027-01-15T14:00:00+00:00");
  });

  it("needs a time for schedule, and takes one only then", async () => {
    const missing = await tool("create_post").run({ caption: "Hi", account_ids: [ACCOUNT], when: "schedule" }, ready());
    const extra = await tool("create_post").run(
      { caption: "Hi", account_ids: [ACCOUNT], when: "now", schedule_at: "2027-01-15T09:00:00-05:00" },
      ready(),
    );
    const noOffset = await tool("create_post").run(
      { caption: "Hi", account_ids: [ACCOUNT], when: "schedule", schedule_at: "2027-01-15T09:00:00" },
      ready(),
    );
    expect([missing.failed, extra.failed, noOffset.failed]).toEqual([true, true, true]);
    expect(saveNewPost).not.toHaveBeenCalled();
  });

  it("refuses bad arguments before saving anything", async () => {
    const empty = await tool("create_post").run({ caption: "   ", account_ids: [], when: "draft" }, ready());
    const badId = await tool("create_post").run({ caption: "Hi", account_ids: ["nope"], when: "draft" }, ready());
    const badWhen = await tool("create_post").run({ caption: "Hi", account_ids: [], when: "soon" }, ready());
    expect([empty.failed, badId.failed, badWhen.failed]).toEqual([true, true, true]);
    expect(saveNewPost).not.toHaveBeenCalled();
  });

  it("stops at the daily limit", async () => {
    const result = await tool("create_post").run(
      { caption: "Hi", account_ids: [], when: "draft" },
      session({ posts: { count: DAILY_POST_LIMIT } }),
    );
    expect(result.failed).toBe(true);
    expect(saveNewPost).not.toHaveBeenCalled();
  });

  it("does not save when today's posts cannot be counted", async () => {
    const result = await tool("create_post").run(
      { caption: "Hi", account_ids: [], when: "draft" },
      session({ posts: { error: { message: "boom" } } }),
    );
    expect(result.failed).toBe(true);
    expect(saveNewPost).not.toHaveBeenCalled();
  });

  it("hands back the composer's reasons when the post is refused", async () => {
    saveNewPost.mockResolvedValue({ ok: false, error: "Fix these before posting:", issues: ["dana.tt (TikTok): needs a video"] });
    const result = await tool("create_post").run({ caption: "Hi", account_ids: [ACCOUNT], when: "now" }, ready());
    expect(result.failed).toBe(true);
    expect(result.text).toBe("Fix these before posting:\n- dana.tt (TikTok): needs a video");
  });
});
