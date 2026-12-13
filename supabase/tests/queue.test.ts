import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addEditor, anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let erin: string; // an editor in Alice's workspace
let wsA: string;
let wsB: string;
let tiktok: string; // Alice's
let youtube: string; // Alice's
let bobTiktok: string;

const DAY = 24 * 60 * 60 * 1000;

/** Midnight UTC `days` from today. */
function utcDay(days: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
}

/** `days` from today at `hour`:00 UTC, as the database returns it. */
function utcAt(days: number, hour: number): string {
  return new Date(utcDay(days).getTime() + hour * 60 * 60 * 1000).toISOString();
}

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

async function slot(q: Db, conn: string, weekday: number, time: string): Promise<void> {
  await q.query("insert into public.posting_slots (connection_id, weekday, local_time) values ($1, $2, $3)", [conn, weekday, time]);
}

async function draft(q: Db, ws: string, conns: string[]): Promise<string> {
  const { rows } = await q.query<{ id: string }>("insert into public.posts (workspace_id, caption) values ($1, 'hello') returning id", [ws]);
  const id = rows[0]!.id;
  for (const c of conns) await q.query("insert into public.post_targets (post_id, connection_id) values ($1, $2)", [id, c]);
  return id;
}

async function queue(q: Db, postId: string): Promise<string> {
  const { rows } = await q.query<{ at: Date }>("select public.queue_post($1) as at", [postId]);
  return rows[0]!.at.toISOString();
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  erin = await createUser(db, "Erin");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  await addEditor(db, wsA, erin);
  tiktok = await connection(wsA, "tiktok", "tt-alice-queue");
  youtube = await connection(wsA, "youtube", "yt-alice-queue");
  bobTiktok = await connection(wsB, "tiktok", "tt-bob-queue");
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob, erin]]);
  await db.end();
});

describe("posting times", () => {
  it("a member adds a time to their own account and the workspace is filled in", async () => {
    await as(db, user(erin), async (q) => {
      await slot(q, tiktok, 1, "09:30");
      const { rows } = await q.query("select workspace_id, weekday, local_time, created_by from public.posting_slots");
      expect(rows).toEqual([{ workspace_id: wsA, weekday: 1, local_time: "09:30:00", created_by: erin }]);
    });
  });

  it("nobody adds a time to another workspace's account", async () => {
    await as(db, user(bob), async (q) => {
      await rejects(q, "insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 1, '09:00')", [tiktok], /row-level security/);
    });
  });

  it("members only see and delete their own workspace's times", async () => {
    await db.query("insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 2, '08:00')", [tiktok]);
    try {
      await as(db, user(bob), async (q) => {
        expect((await q.query("select id from public.posting_slots")).rows).toEqual([]);
        expect((await q.query("delete from public.posting_slots")).rowCount).toBe(0);
      });
      await as(db, user(alice), async (q) => {
        expect((await q.query("delete from public.posting_slots")).rowCount).toBe(1);
      });
    } finally {
      await db.query("delete from public.posting_slots where connection_id = $1", [tiktok]);
    }
  });

  it("signed-out visitors are refused", async () => {
    await as(db, anon, async (q) => {
      await rejects(q, "select * from public.posting_slots", [], /permission denied/);
      await rejects(q, "select public.queue_post($1)", [wsA], /permission denied/);
    });
  });

  it("refuses the same time twice, seconds, a bad weekday and a client-chosen workspace", async () => {
    await as(db, user(alice), async (q) => {
      await slot(q, tiktok, 3, "12:00");
      await rejects(q, "insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 3, '12:00')", [tiktok], /duplicate key/);
      await rejects(q, "insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 3, '12:00:30')", [tiktok], /check constraint/);
      await rejects(q, "insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 7, '12:00')", [tiktok], /check constraint/);
      await rejects(q, "insert into public.posting_slots (workspace_id, connection_id, weekday, local_time) values ($1, $2, 4, '12:00')", [wsA, tiktok], /permission denied/);
    });
  });

  it("stops at 70 times per account", async () => {
    await as(db, user(alice), async (q) => {
      await q.query(
        `insert into public.posting_slots (connection_id, weekday, local_time)
         select $1, d, make_time(h, 0, 0) from generate_series(0, 6) d, generate_series(0, 9) h`,
        [tiktok],
      );
      await rejects(q, "insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 0, '23:00')", [tiktok], /too_many_slots/);
    });
  });
});

describe("workspace time zone", () => {
  it("the owner sets a real zone name; abbreviations and offsets are refused", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query("update public.workspaces set time_zone = 'America/New_York' where id = $1", [wsA])).rowCount).toBe(1);
      await rejects(q, "update public.workspaces set time_zone = 'EST' where id = $1", [wsA], /unknown_time_zone/);
      await rejects(q, "update public.workspaces set time_zone = 'UTC+5' where id = $1", [wsA], /unknown_time_zone/);
      await rejects(q, "update public.workspaces set time_zone = 'Etc/GMT+5' where id = $1", [wsA], /unknown_time_zone/);
      await rejects(q, "update public.workspaces set time_zone = 'Mars/Olympus' where id = $1", [wsA], /unknown_time_zone/);
      expect((await q.query("update public.workspaces set time_zone = 'UTC' where id = $1", [wsA])).rowCount).toBe(1);
    });
  });

  it("an editor cannot change it", async () => {
    await as(db, user(erin), async (q) => {
      expect((await q.query("update public.workspaces set time_zone = 'Europe/Paris' where id = $1", [wsA])).rowCount).toBe(0);
    });
  });
});

describe("add to queue", () => {
  it("takes the next posting time, then the one after it", async () => {
    await as(db, user(alice), async (q) => {
      const weekday = utcDay(1).getUTCDay();
      await slot(q, tiktok, weekday, "10:00");
      const first = await draft(q, wsA, [tiktok]);
      const second = await draft(q, wsA, [tiktok]);
      expect(await queue(q, first)).toBe(utcAt(1, 10));
      expect(await queue(q, second)).toBe(utcAt(8, 10));
      const { rows } = await q.query("select status, publish_at from public.posts where id = $1", [first]);
      expect(rows[0].status).toBe("scheduled");
      expect(rows[0].publish_at.toISOString()).toBe(utcAt(1, 10));
      const targets = await q.query("select status from public.post_targets where post_id = $1", [first]);
      expect(targets.rows).toEqual([{ status: "scheduled" }]);
    });
  });

  it("a post to two accounts takes the earliest open time of either, and holds it for both", async () => {
    await as(db, user(alice), async (q) => {
      const weekday = utcDay(1).getUTCDay();
      await slot(q, tiktok, weekday, "10:00");
      await slot(q, youtube, weekday, "15:00");
      const both = await draft(q, wsA, [tiktok, youtube]);
      expect(await queue(q, both)).toBe(utcAt(1, 10));
      // YouTube's own next time is still free; TikTok's is taken until next week.
      expect(await queue(q, await draft(q, wsA, [youtube]))).toBe(utcAt(1, 15));
      expect(await queue(q, await draft(q, wsA, [tiktok]))).toBe(utcAt(8, 10));
      // Both of tomorrow's times now hold a post that goes to one of these two accounts.
      expect(await queue(q, await draft(q, wsA, [tiktok, youtube]))).toBe(utcAt(8, 15));
    });
  });

  it("a cancelled post gives its time back", async () => {
    await as(db, user(alice), async (q) => {
      await slot(q, tiktok, utcDay(1).getUTCDay(), "10:00");
      const first = await draft(q, wsA, [tiktok]);
      await queue(q, first);
      await q.query("update public.posts set status = 'cancelled' where id = $1", [first]);
      expect(await queue(q, await draft(q, wsA, [tiktok]))).toBe(utcAt(1, 10));
    });
  });

  it("reads posting times in the workspace's time zone", async () => {
    await db.query("update public.workspaces set time_zone = 'America/New_York' where id = $1", [wsA]);
    try {
      await as(db, user(alice), async (q) => {
        for (let d = 0; d < 7; d++) await slot(q, tiktok, d, "09:00");
        const at = new Date(await queue(q, await draft(q, wsA, [tiktok])));
        const local = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
        expect(local).toBe("09:00");
        expect(at.getTime()).toBeGreaterThan(Date.now());
        expect(at.getTime()).toBeLessThanOrEqual(Date.now() + DAY + 60 * 60 * 1000);
      });
    } finally {
      await db.query("update public.workspaces set time_zone = null where id = $1", [wsA]);
    }
  });

  it("says so when the accounts have no posting times", async () => {
    await as(db, user(alice), async (q) => {
      const post = await draft(q, wsA, [youtube]);
      await rejects(q, "select public.queue_post($1)", [post], /no_posting_times/);
      await rejects(q, "select public.queue_post($1)", [await draft(q, wsA, [])], /no_posting_times/);
    });
  });

  it("only queues drafts", async () => {
    await as(db, user(alice), async (q) => {
      await slot(q, tiktok, 0, "10:00");
      const post = await draft(q, wsA, [tiktok]);
      await queue(q, post);
      await rejects(q, "select public.queue_post($1)", [post], /post_not_draft/);
    });
  });

  it("refuses another workspace's post", async () => {
    await db.query("insert into public.posting_slots (connection_id, weekday, local_time) values ($1, 0, '10:00')", [bobTiktok]);
    const { rows } = await db.query<{ id: string }>("insert into public.posts (workspace_id, caption) values ($1, 'bob') returning id", [wsB]);
    await db.query("insert into public.post_targets (post_id, connection_id) values ($1, $2)", [rows[0]!.id, bobTiktok]);
    await as(db, user(alice), async (q) => {
      await rejects(q, "select public.queue_post($1)", [rows[0]!.id], /post_not_found/);
    });
    const after = await db.query("select status from public.posts where id = $1", [rows[0]!.id]);
    expect(after.rows).toEqual([{ status: "draft" }]);
  });
});
