import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let wsA: string;
let wsB: string;
let campaign: string; // Alice's
let bobCampaign: string;

async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

async function newCampaign(workspaceId: string, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.campaigns (workspace_id, name, starts_on, ends_on) values ($1, $2, '2026-12-01', '2026-12-31') returning id",
    [workspaceId, name],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  campaign = await newCampaign(wsA, "ResumeReady launch");
  bobCampaign = await newCampaign(wsB, "Bob's campaign");
  await db.query("insert into public.campaign_research (campaign_id, workspace_id, topic, queries) values ($1, $2, 'resume tips', '{resume tips}')", [
    campaign,
    wsA,
  ]);
  await db.query(
    `insert into public.competitor_posts (workspace_id, campaign_id, network, remote_id, title, views, author_remote_id, author_name, author_followers)
     values ($1, $2, 'youtube', 'v1', 'Fix your resume', 90000, 'UCa', 'Career Coach', 1200)`,
    [wsA, campaign],
  );
});

afterAll(async () => {
  await db.query("delete from public.api_quota_usage where api like 'test-%'");
  await db.query("delete from auth.users where id = any($1)", [[alice, bob]]);
  await db.end();
});

describe("competitor research", () => {
  it("a member reads their own workspace's research", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query("select topic, queries from public.campaign_research")).rows).toEqual([{ topic: "resume tips", queries: ["resume tips"] }]);
      expect((await q.query("select remote_id, views, author_followers from public.competitor_posts")).rows).toEqual([
        { remote_id: "v1", views: "90000", author_followers: "1200" },
      ]);
    });
  });

  it("another workspace sees nothing", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("select campaign_id from public.campaign_research")).rows).toEqual([]);
      expect((await q.query("select id from public.competitor_posts")).rows).toEqual([]);
    });
  });

  it("members cannot write research, and visitors cannot read it", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "update public.campaign_research set topic = 'something else'", [], /permission denied/);
      await rejects(q, "delete from public.competitor_posts", [], /permission denied/);
      await rejects(
        q,
        "insert into public.competitor_posts (workspace_id, campaign_id, network, remote_id, author_remote_id) values ($1, $2, 'youtube', 'x', 'UCx')",
        [wsA, campaign],
        /permission denied/,
      );
    });
    await as(db, anon, async (q) => {
      await rejects(q, "select * from public.campaign_research", [], /permission denied/);
      await rejects(q, "select * from public.competitor_posts", [], /permission denied/);
    });
  });

  it("research cannot point at another workspace's campaign", async () => {
    await expect(
      db.query("insert into public.campaign_research (campaign_id, workspace_id, topic) values ($1, $2, 'resume tips')", [bobCampaign, wsA]),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.query(
        "insert into public.competitor_posts (workspace_id, campaign_id, network, remote_id, author_remote_id) values ($1, $2, 'youtube', 'v9', 'UCz')",
        [wsA, bobCampaign],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("checks the topic, and saves a post once per campaign", async () => {
    await expect(db.query("update public.campaign_research set topic = ' a ' where campaign_id = $1", [campaign])).rejects.toThrow(/check constraint/);
    await expect(
      db.query(
        "insert into public.competitor_posts (workspace_id, campaign_id, network, remote_id, author_remote_id) values ($1, $2, 'youtube', 'v1', 'UCa')",
        [wsA, campaign],
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it("goes when the campaign is deleted", async () => {
    await db.query("begin");
    await db.query("delete from public.campaigns where id = $1", [campaign]);
    expect((await db.query("select campaign_id from public.campaign_research where campaign_id = $1", [campaign])).rows).toEqual([]);
    expect((await db.query("select id from public.competitor_posts where campaign_id = $1", [campaign])).rows).toEqual([]);
    await db.query("rollback");
  });
});

describe("shared API quota", () => {
  const claim = async (api: string, cost: number, limit: number) =>
    (await db.query<{ ok: boolean }>("select public.claim_api_quota($1, $2, $3, 'America/Los_Angeles') as ok", [api, cost, limit])).rows[0]!.ok;

  it("counts up to the limit and then refuses without counting", async () => {
    expect(await claim("test-search", 2, 5)).toBe(true);
    expect(await claim("test-search", 2, 5)).toBe(true);
    expect(await claim("test-search", 2, 5)).toBe(false);
    expect(await claim("test-search", 1, 5)).toBe(true);
    expect(await claim("test-search", 1, 5)).toBe(false);
    expect((await db.query("select used from public.api_quota_usage where api = 'test-search'")).rows).toEqual([{ used: 5 }]);
  });

  it("refuses a cost of zero or one larger than the whole limit", async () => {
    expect(await claim("test-other", 0, 5)).toBe(false);
    expect(await claim("test-other", 6, 5)).toBe(false);
    expect((await db.query("select used from public.api_quota_usage where api = 'test-other'")).rows).toEqual([]);
  });

  it("is closed to members and visitors", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "select public.claim_api_quota('test-search', 1, 5, 'UTC')", [], /permission denied/);
      await rejects(q, "select * from public.api_quota_usage", [], /permission denied/);
    });
    await as(db, anon, async (q) => {
      await rejects(q, "select public.claim_api_quota('test-search', 1, 5, 'UTC')", [], /permission denied/);
    });
  });
});
