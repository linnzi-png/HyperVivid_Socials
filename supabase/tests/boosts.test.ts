import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let wsA: string;
let connA: string;
let connB: string;
let ruleA: string;

async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

const connection = async (ws: string, remote: string) =>
  (
    await db.query<{ id: string }>(
      `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
       values ($1, 'youtube', 'channel', $2, 'Channel') returning id`,
      [ws, remote],
    )
  ).rows[0]!.id;

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  wsA = await workspaceOf(db, alice);
  connA = await connection(wsA, "yt-alice-boost");
  connB = await connection(await workspaceOf(db, bob), "yt-bob-boost");
  ruleA = (
    await db.query<{ id: string }>(
      `insert into public.boost_rules (connection_id, metric, threshold, action, link) values ($1, 'likes', 100, 'reply_link', 'https://example.com/a') returning id`,
      [connA],
    )
  ).rows[0]!.id;
  await db.query(
    `insert into public.boost_actions (workspace_id, rule_id, connection_id, post_remote_id, metric_value) values ($1, $2, $3, 'vid-1', 120)`,
    [wsA, ruleA, connA],
  );
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob]]);
  await db.end();
});

describe("boost rules", () => {
  it("a member adds a rule for their own account; the workspace and creator are filled in", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query(
        `insert into public.boost_rules (connection_id, metric, threshold, action, automatic) values ($1, 'comments', 5, 'repost', true)
         returning workspace_id, created_by, enabled, message, link`,
        [connA],
      );
      expect(rows).toEqual([{ workspace_id: wsA, created_by: alice, enabled: true, message: "", link: null }]);
    });
  });

  it("nobody adds a rule on another workspace's account, or names a workspace themselves", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, `insert into public.boost_rules (connection_id, metric, threshold, action) values ($1, 'likes', 5, 'repost')`, [connB], /row-level security/);
      await rejects(
        q,
        `insert into public.boost_rules (workspace_id, connection_id, metric, threshold, action) values ($1, $2, 'likes', 5, 'repost')`,
        [wsA, connA],
        /permission denied/,
      );
    });
  });

  it("refuses a comment rule without an https link, a bad number and an unknown action", async () => {
    await as(db, user(alice), async (q) => {
      const insert = `insert into public.boost_rules (connection_id, metric, threshold, action, link) values ($1, $2, $3, $4, $5)`;
      await rejects(q, insert, [connA, "likes", 10, "reply_link", null], /boost_rules_reply_has_link/);
      await rejects(q, insert, [connA, "likes", 10, "reply_link", "http://example.com"], /check constraint/);
      await rejects(q, insert, [connA, "likes", 10, "reply_link", "https://example.com/a b"], /check constraint/);
      await rejects(q, insert, [connA, "likes", 0, "repost", null], /check constraint/);
      await rejects(q, insert, [connA, "views", 10, "repost", null], /check constraint/);
      await rejects(q, insert, [connA, "likes", 10, "delete_post", null], /check constraint/);
    });
  });

  it("caps the rules on one account", async () => {
    await as(db, user(alice), async (q) => {
      for (let i = 0; i < 9; i += 1) {
        await q.query(`insert into public.boost_rules (connection_id, metric, threshold, action) values ($1, 'likes', $2, 'repost')`, [connA, 10 + i]);
      }
      await rejects(q, `insert into public.boost_rules (connection_id, metric, threshold, action) values ($1, 'likes', 999, 'repost')`, [connA], /too_many_rules/);
    });
  });

  it("a member can pause and remove a rule, but not rewrite it", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query("update public.boost_rules set enabled = false where id = $1 returning enabled", [ruleA])).rows).toEqual([{ enabled: false }]);
      await rejects(q, "update public.boost_rules set link = 'https://evil.example' where id = $1", [ruleA], /permission denied/);
      await rejects(q, "update public.boost_rules set workspace_id = gen_random_uuid() where id = $1", [ruleA], /permission denied/);
      expect((await q.query("delete from public.boost_rules where id = $1 returning id", [ruleA])).rows).toHaveLength(1);
      // What the rule caught goes with it.
      expect((await q.query("select id from public.boost_actions")).rows).toEqual([]);
    });
  });

  it("another workspace and signed-out visitors see and change nothing", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("select id from public.boost_rules")).rows).toEqual([]);
      expect((await q.query("select id from public.boost_actions")).rows).toEqual([]);
      expect((await q.query("update public.boost_rules set enabled = false returning id")).rows).toEqual([]);
      expect((await q.query("delete from public.boost_rules returning id")).rows).toEqual([]);
    });
    await as(db, anon, async (q) => {
      await rejects(q, "select id from public.boost_rules", [], /permission denied/);
      await rejects(q, "select id from public.boost_actions", [], /permission denied/);
    });
  });
});

describe("what the rules caught", () => {
  it("a member reads it but cannot write it", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query("select post_remote_id, status, metric_value from public.boost_actions")).rows).toEqual([
        { post_remote_id: "vid-1", status: "waiting", metric_value: "120" },
      ]);
      await rejects(q, "update public.boost_actions set status = 'approved'", [], /permission denied/);
      await rejects(q, "delete from public.boost_actions", [], /permission denied/);
      await rejects(
        q,
        "insert into public.boost_actions (workspace_id, rule_id, connection_id, post_remote_id, metric_value) values ($1, $2, $3, 'x', 1)",
        [wsA, ruleA, connA],
        /permission denied/,
      );
    });
  });

  it("a rule catches a post only once", async () => {
    await expect(
      db.query("insert into public.boost_actions (workspace_id, rule_id, connection_id, post_remote_id, metric_value) values ($1, $2, $3, 'vid-1', 500)", [wsA, ruleA, connA]),
    ).rejects.toThrow(/duplicate key/);
  });
});
