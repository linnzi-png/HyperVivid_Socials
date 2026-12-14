import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let wsA: string;
let wsB: string;
let conn: string; // Alice's

async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
     values ($1, 'youtube', 'channel', 'yt-alice-stats', 'Channel') returning id`,
    [wsA],
  );
  conn = rows[0]!.id;
  await db.query(
    `insert into public.network_posts (workspace_id, connection_id, network, remote_id, title, views, likes)
     values ($1, $2, 'youtube', 'vid-1', 'First video', 120, 9)`,
    [wsA, conn],
  );
  await db.query("insert into public.connection_stats (connection_id, workspace_id, followers, synced_at) values ($1, $2, 42, now())", [conn, wsA]);
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob]]);
  await db.end();
});

describe("saved post numbers", () => {
  it("a member reads their own workspace's posts and account numbers", async () => {
    await as(db, user(alice), async (q) => {
      const posts = await q.query("select remote_id, title, views, likes, comments from public.network_posts");
      expect(posts.rows).toEqual([{ remote_id: "vid-1", title: "First video", views: "120", likes: "9", comments: null }]);
      const stats = await q.query("select connection_id, followers from public.connection_stats");
      expect(stats.rows).toEqual([{ connection_id: conn, followers: "42" }]);
    });
  });

  it("another workspace sees nothing", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("select id from public.network_posts")).rows).toEqual([]);
      expect((await q.query("select connection_id from public.connection_stats")).rows).toEqual([]);
    });
  });

  it("members cannot write numbers, even in their own workspace", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(
        q,
        "insert into public.network_posts (workspace_id, connection_id, network, remote_id) values ($1, $2, 'youtube', 'fake')",
        [wsA, conn],
        /permission denied/,
      );
      await rejects(q, "update public.network_posts set views = 1000000", [], /permission denied/);
      await rejects(q, "delete from public.network_posts", [], /permission denied/);
      await rejects(q, "update public.connection_stats set followers = 1000000", [], /permission denied/);
    });
    await as(db, user(bob), async (q) => {
      await rejects(q, "insert into public.connection_stats (connection_id, workspace_id) values ($1, $2)", [conn, wsB], /permission denied/);
    });
  });

  it("signed-out visitors are refused", async () => {
    await as(db, anon, async (q) => {
      await rejects(q, "select * from public.network_posts", [], /permission denied/);
      await rejects(q, "select * from public.connection_stats", [], /permission denied/);
    });
  });

  it("the same post is saved once per account, and goes when the account is disconnected", async () => {
    await expect(
      db.query("insert into public.network_posts (workspace_id, connection_id, network, remote_id) values ($1, $2, 'youtube', 'vid-1')", [wsA, conn]),
    ).rejects.toThrow(/duplicate key/);
    await db.query("begin");
    await db.query("delete from public.social_connections where id = $1", [conn]);
    expect((await db.query("select id from public.network_posts where connection_id = $1", [conn])).rows).toEqual([]);
    expect((await db.query("select connection_id from public.connection_stats where connection_id = $1", [conn])).rows).toEqual([]);
    await db.query("rollback");
  });
});
