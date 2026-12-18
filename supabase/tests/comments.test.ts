import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let wsA: string;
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
  await workspaceOf(db, bob);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
     values ($1, 'youtube', 'channel', 'yt-alice-comments', 'Channel') returning id`,
    [wsA],
  );
  conn = rows[0]!.id;
  await db.query(
    `insert into public.network_comments (workspace_id, connection_id, network, remote_id, post_remote_id, body, likes)
     values ($1, $2, 'youtube', 'c-1', 'vid-1', 'Great video', 2)`,
    [wsA, conn],
  );
  await db.query(
    `insert into public.connection_stats (connection_id, workspace_id, comments_read_at, comments_summary)
     values ($1, $2, now(), '{"overview":"People liked it."}')`,
    [conn, wsA],
  );
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob]]);
  await db.end();
});

describe("saved comments", () => {
  it("a member reads their own workspace's comments and the summary", async () => {
    await as(db, user(alice), async (q) => {
      const comments = await q.query("select remote_id, post_remote_id, body, likes from public.network_comments");
      expect(comments.rows).toEqual([{ remote_id: "c-1", post_remote_id: "vid-1", body: "Great video", likes: "2" }]);
      const stats = await q.query("select comments_summary from public.connection_stats");
      expect(stats.rows).toEqual([{ comments_summary: { overview: "People liked it." } }]);
    });
  });

  it("another workspace sees nothing", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("select id from public.network_comments")).rows).toEqual([]);
    });
  });

  it("members cannot write comments or the summary", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(
        q,
        "insert into public.network_comments (workspace_id, connection_id, network, remote_id, body) values ($1, $2, 'youtube', 'fake', 'x')",
        [wsA, conn],
        /permission denied/,
      );
      await rejects(q, "update public.network_comments set body = 'changed'", [], /permission denied/);
      await rejects(q, "delete from public.network_comments", [], /permission denied/);
      await rejects(q, `update public.connection_stats set comments_summary = '{"overview":"mine"}'`, [], /permission denied/);
    });
  });

  it("signed-out visitors are refused", async () => {
    await as(db, anon, async (q) => {
      await rejects(q, "select * from public.network_comments", [], /permission denied/);
    });
  });

  it("has no column for who wrote a comment", async () => {
    const { rows } = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'network_comments' order by column_name",
    );
    expect(rows.map((r) => r.column_name)).toEqual(
      ["body", "connection_id", "fetched_at", "id", "likes", "network", "post_remote_id", "published_at", "remote_id", "workspace_id"],
    );
  });

  it("refuses an empty comment and a summary that is not an object", async () => {
    await expect(
      db.query("insert into public.network_comments (workspace_id, connection_id, network, remote_id, body) values ($1, $2, 'youtube', 'c-2', '')", [wsA, conn]),
    ).rejects.toThrow(/check constraint/);
    await expect(db.query(`update public.connection_stats set comments_summary = '"text"' where connection_id = $1`, [conn])).rejects.toThrow(
      /check constraint/,
    );
  });

  it("the same comment is saved once per account, and goes when the account is disconnected", async () => {
    await expect(
      db.query("insert into public.network_comments (workspace_id, connection_id, network, remote_id, body) values ($1, $2, 'youtube', 'c-1', 'again')", [wsA, conn]),
    ).rejects.toThrow(/duplicate key/);
    await db.query("begin");
    await db.query("delete from public.social_connections where id = $1", [conn]);
    expect((await db.query("select id from public.network_comments where connection_id = $1", [conn])).rows).toEqual([]);
    await db.query("rollback");
  });
});
