import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addEditor, anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let erin: string; // an editor in Alice's workspace
let wsA: string;
let wsB: string;
let linkedin: string; // Alice's
let bobLinkedin: string;

async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

async function connection(ws: string, network: string, remoteId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
     values ($1, $2, 'personal', $3, 'Account') returning id`,
    [ws, network, remoteId],
  );
  return rows[0]!.id;
}

const ADD = "insert into public.content_feeds (workspace_id, url, connection_ids) values ($1, $2, $3) returning id";

async function follow(q: Db, ws: string, url: string, conns: string[]): Promise<string> {
  const { rows } = await q.query<{ id: string }>(ADD, [ws, url, conns]);
  return rows[0]!.id;
}

/** Runs `fn` the way the server's own client does: as service_role, rolled back afterwards. */
async function asServer<T>(fn: (q: Db) => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query("set local role service_role");
    return await fn(db);
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  erin = await createUser(db, "Erin");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  await addEditor(db, wsA, erin);
  linkedin = await connection(wsA, "linkedin", "li-alice-feeds");
  bobLinkedin = await connection(wsB, "linkedin", "li-bob-feeds");
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob, erin]]);
  await db.end();
});

describe("feeds", () => {
  it("a member follows a feed for their own account and is recorded as its creator", async () => {
    await as(db, user(erin), async (q) => {
      await follow(q, wsA, "https://acme.example/feed.xml", [linkedin]);
      const { rows } = await q.query("select workspace_id, mode, tone, enabled, created_by, last_checked_at from public.content_feeds");
      expect(rows).toEqual([{ workspace_id: wsA, mode: "draft", tone: "friendly", enabled: true, created_by: erin, last_checked_at: null }]);
    });
  });

  it("an outsider can't follow a feed in someone else's workspace, and can't see theirs", async () => {
    const id = await follow(db, wsA, "https://acme.example/private.xml", [linkedin]);
    try {
      await as(db, user(bob), async (q) => {
        await rejects(q, ADD, [wsA, "https://bob.example/feed.xml", [linkedin]], /row-level security/);
        expect((await q.query("select id from public.content_feeds")).rows).toEqual([]);
        expect((await q.query("delete from public.content_feeds where id = $1", [id])).rowCount).toBe(0);
      });
      await as(db, anon, (q) => rejects(q, "select id from public.content_feeds", [], /permission denied/));
    } finally {
      await db.query("delete from public.content_feeds where id = $1", [id]);
    }
  });

  it("refuses an account from another workspace, on add and on change", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, ADD, [wsA, "https://acme.example/a.xml", [bobLinkedin]], /not connected to this workspace/);
      await rejects(q, ADD, [wsA, "https://acme.example/a.xml", [linkedin, bobLinkedin]], /not connected to this workspace/);
      const id = await follow(q, wsA, "https://acme.example/a.xml", [linkedin]);
      await rejects(q, "update public.content_feeds set connection_ids = $2 where id = $1", [id, [bobLinkedin]], /not connected to this workspace/);
    });
  });

  it("refuses addresses that aren't https, the same feed twice, and a sixth feed", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, ADD, [wsA, "http://acme.example/feed.xml", [linkedin]], /check constraint/);
      await rejects(q, ADD, [wsA, "https://acme.example/fe ed.xml", [linkedin]], /check constraint/);
      await rejects(q, ADD, [wsA, "https://acme.example/none.xml", []], /check constraint/);
      for (let i = 1; i <= 5; i++) await follow(q, wsA, `https://acme.example/${i}.xml`, [linkedin]);
      await rejects(q, ADD, [wsA, "https://acme.example/1.xml", [linkedin]], /too_many_feeds|duplicate key/);
      await rejects(q, ADD, [wsA, "https://acme.example/6.xml", [linkedin]], /too_many_feeds/);
    });
  });

  it("a member can pause a feed but can't write its check results or move it", async () => {
    await as(db, user(alice), async (q) => {
      const id = await follow(q, wsA, "https://acme.example/b.xml", [linkedin]);
      await q.query("update public.content_feeds set enabled = false, mode = 'queue' where id = $1", [id]);
      await rejects(q, "update public.content_feeds set last_error = 'x' where id = $1", [id], /permission denied/);
      await rejects(q, "update public.content_feeds set primed = true where id = $1", [id], /permission denied/);
      await rejects(q, "insert into public.content_feeds (workspace_id, url, connection_ids, primed) values ($1, 'https://acme.example/p.xml', $2, true)", [wsA, [linkedin]], /permission denied/);
      const { rows } = await q.query("select primed from public.content_feeds where id = $1", [id]);
      expect(rows[0].primed).toBe(false);
      await rejects(q, "update public.content_feeds set url = 'https://evil.example/x' where id = $1", [id], /permission denied/);
      await rejects(q, "update public.content_feeds set workspace_id = $2 where id = $1", [id, wsB], /permission denied/);
    });
  });

  it("keeps a campaign from another workspace out", async () => {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.campaigns (workspace_id, name, starts_on, ends_on) values ($1, 'Bob launch', '2026-12-01', '2026-12-31') returning id",
      [wsB],
    );
    try {
      await as(db, user(alice), (q) =>
        rejects(q, "insert into public.content_feeds (workspace_id, url, connection_ids, campaign_id) values ($1, $2, $3, $4)",
          [wsA, "https://acme.example/c.xml", [linkedin], rows[0]!.id], /foreign key/),
      );
    } finally {
      await db.query("delete from public.campaigns where id = $1", [rows[0]!.id]);
    }
  });
});

describe("feed entries", () => {
  it("members read their entries; only the server writes them; an entry is claimed once", async () => {
    const feed = await follow(db, wsA, "https://acme.example/entries.xml", [linkedin]);
    try {
      const claim = `insert into public.feed_items (feed_id, workspace_id, guid, status) values ($1, $2, 'post-1', 'working')
                     on conflict (feed_id, guid) do nothing returning id`;
      await asServer(async (q) => {
        expect((await q.query(claim, [feed, wsA])).rowCount).toBe(1);
        expect((await q.query(claim, [feed, wsA])).rowCount).toBe(0);
      });
      await db.query("insert into public.feed_items (feed_id, workspace_id, guid) values ($1, $2, 'old-1')", [feed, wsA]);
      await as(db, user(erin), async (q) => {
        expect((await q.query("select guid, status from public.feed_items")).rows).toEqual([{ guid: "old-1", status: "seen" }]);
        await rejects(q, "insert into public.feed_items (feed_id, workspace_id, guid) values ($1, $2, 'x')", [feed, wsA], /permission denied/);
        await rejects(q, "update public.feed_items set status = 'drafted'", [], /permission denied/);
      });
      await as(db, user(bob), async (q) => {
        expect((await q.query("select guid from public.feed_items")).rows).toEqual([]);
      });
      await db.query("delete from public.content_feeds where id = $1", [feed]);
      expect((await db.query("select 1 from public.feed_items where feed_id = $1", [feed])).rowCount).toBe(0);
    } finally {
      await db.query("delete from public.content_feeds where id = $1", [feed]);
    }
  });
});

describe("what the server may now do without a signed-in member", () => {
  it("the server counts an AI request and queues a post; an outsider still can't", async () => {
    await asServer(async (q) => {
      const { rows } = await q.query<{ allowed: boolean }>("select public.record_ai_request($1, 'caption', 2) as allowed", [wsA]);
      expect(rows[0]!.allowed).toBe(true);

      await q.query("insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 1, '09:00')", [linkedin]);
      const post = await q.query<{ id: string }>("insert into public.posts (workspace_id, caption, created_by) values ($1, 'from a feed', $2) returning id", [wsA, alice]);
      await q.query("insert into public.post_targets (post_id, connection_id) values ($1, $2)", [post.rows[0]!.id, linkedin]);
      const queued = await q.query<{ at: Date }>("select public.queue_post($1) as at", [post.rows[0]!.id]);
      expect(queued.rows[0]!.at.getTime()).toBeGreaterThan(Date.now());
      const saved = await q.query("select status, created_by from public.posts where id = $1", [post.rows[0]!.id]);
      expect(saved.rows).toEqual([{ status: "scheduled", created_by: alice }]);
    });

    const { rows } = await db.query<{ id: string }>("insert into public.posts (workspace_id, caption) values ($1, 'private') returning id", [wsA]);
    try {
      await as(db, user(bob), async (q) => {
        await rejects(q, "select public.record_ai_request($1, 'caption', 2)", [wsA], /not a member/);
        await rejects(q, "select public.queue_post($1)", [rows[0]!.id], /post_not_found/);
      });
      await as(db, anon, async (q) => {
        await rejects(q, "select public.record_ai_request($1, 'caption', 2)", [wsA], /permission denied/);
        await rejects(q, "select public.queue_post($1)", [rows[0]!.id], /permission denied/);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [rows[0]!.id]);
    }
  });
});
