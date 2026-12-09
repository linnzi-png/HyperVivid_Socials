import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let other: Db;
let alice: string;
let bob: string;
let wsA: string;
let wsB: string;
let connA: string; // Alice's TikTok
let connA2: string; // Alice's YouTube
let connB: string; // Bob's TikTok

async function connection(ws: string, network: string, remoteId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
     values ($1, $2, 'personal', $3, 'Account') returning id`,
    [ws, network, remoteId],
  );
  return rows[0]!.id;
}

/** Expects `sql` to fail with `pattern`, inside a savepoint so the transaction stays usable. */
async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

/** A post and its targets, created directly (as the server would in a test fixture). */
async function postWithTargets(ws: string, conns: string[], status = "draft", publishAt: string | null = null) {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.posts (workspace_id, caption, status, publish_at) values ($1, 'hello', $2, $3) returning id",
    [ws, status, publishAt],
  );
  const postId = rows[0]!.id;
  for (const c of conns) {
    await db.query("insert into public.post_targets (post_id, connection_id) values ($1, $2)", [postId, c]);
  }
  return postId;
}

async function asService<T>(q: Db, fn: (q: Db) => Promise<T>): Promise<T> {
  await q.query("begin");
  try {
    await q.query("set local role service_role");
    return await fn(q);
  } finally {
    await q.query("rollback");
  }
}

beforeAll(async () => {
  db = await connect();
  other = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  connA = await connection(wsA, "tiktok", "tt-alice");
  connA2 = await connection(wsA, "youtube", "yt-alice");
  connB = await connection(wsB, "tiktok", "tt-bob");
  await db.query(
    "insert into public.social_connection_tokens (connection_id, access_token) values ($1, 'enc:secret'), ($2, 'enc:secret')",
    [connA, connB],
  );
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob]]);
  await db.end();
  await other.end();
});

describe("connected accounts", () => {
  it("members see their workspace's connections, never another's", async () => {
    const rows = await as(db, user(alice), async (q) =>
      (await q.query("select id from public.social_connections order by network")).rows,
    );
    expect(rows.map((r) => r.id).sort()).toEqual([connA, connA2].sort());
  });

  it("no client can read OAuth tokens, even for their own account", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "select * from public.social_connection_tokens", [], /permission denied/);
    });
  });

  it("clients cannot create or change connections directly", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "insert into public.social_connections (workspace_id, network, account_kind, remote_id) values ($1, 'tiktok', 'personal', 'x')", [wsA], /permission denied/);
      await rejects(q, "update public.social_connections set status = 'active'", [], /permission denied/);
    });
  });
});

describe("posts and targets", () => {
  it("a creator writes a draft, picks accounts, and the targets fill in network and status", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query<{ id: string }>(
        "insert into public.posts (workspace_id, caption) values ($1, 'first post') returning id",
        [wsA],
      );
      const postId = rows[0]!.id;
      await q.query("insert into public.post_targets (post_id, connection_id) values ($1, $2), ($1, $3)", [postId, connA, connA2]);
      const targets = await q.query("select network, status, workspace_id from public.post_targets where post_id = $1 order by network", [postId]);
      expect(targets.rows).toEqual([
        { network: "tiktok", status: "draft", workspace_id: wsA },
        { network: "youtube", status: "draft", workspace_id: wsA },
      ]);
      const created = await q.query("select created_by from public.posts where id = $1", [postId]);
      expect(created.rows[0].created_by).toBe(alice);
    });
  });

  it("a creator cannot target another workspace's account", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query<{ id: string }>(
        "insert into public.posts (workspace_id) values ($1) returning id",
        [wsA],
      );
      await rejects(q, "insert into public.post_targets (post_id, connection_id) values ($1, $2)", [rows[0]!.id, connB], /not connected to this workspace/);
    });
  });

  it("a creator cannot post into, or read, another workspace", async () => {
    await as(db, user(bob), async (q) => {
      await rejects(q, "insert into public.posts (workspace_id) values ($1)", [wsA], /row-level security/);
    });
    const postId = await postWithTargets(wsA, [connA]);
    try {
      await as(db, user(bob), async (q) => {
        expect((await q.query("select 1 from public.posts where id = $1", [postId])).rowCount).toBe(0);
        expect((await q.query("select 1 from public.post_targets where post_id = $1", [postId])).rowCount).toBe(0);
        expect((await q.query("update public.posts set caption = 'pwned' where id = $1", [postId])).rowCount).toBe(0);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("clients cannot set a target's status or results themselves", async () => {
    const postId = await postWithTargets(wsA, [connA]);
    try {
      await as(db, user(alice), async (q) => {
        await rejects(q, "update public.post_targets set status = 'published' where post_id = $1", [postId], /permission denied/);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("scheduling, unscheduling and cancelling a post carries over to its targets", async () => {
    const postId = await postWithTargets(wsA, [connA, connA2]);
    try {
      await as(db, user(alice), async (q) => {
        const statuses = async () =>
          (await q.query("select distinct status from public.post_targets where post_id = $1", [postId])).rows.map((r) => r.status);
        await q.query("update public.posts set status = 'scheduled', publish_at = now() + interval '1 day' where id = $1", [postId]);
        expect(await statuses()).toEqual(["scheduled"]);
        await q.query("update public.posts set status = 'draft' where id = $1", [postId]);
        expect(await statuses()).toEqual(["draft"]);
        await q.query("update public.posts set status = 'cancelled' where id = $1", [postId]);
        expect(await statuses()).toEqual(["cancelled"]);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("a scheduled post needs a time", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "insert into public.posts (workspace_id, status) values ($1, 'scheduled')", [wsA], /posts_scheduled_has_time/);
    });
  });

  it("a post that has gone out is frozen, but can still be removed from Amplivid", async () => {
    const postId = await postWithTargets(wsA, [connA]);
    await db.query("update public.post_targets set status = 'published' where post_id = $1", [postId]);
    try {
      await as(db, user(alice), async (q) => {
        await rejects(q, "update public.posts set caption = 'edited' where id = $1", [postId], /already gone out/);
        expect((await q.query("delete from public.posts where id = $1", [postId])).rowCount).toBe(1);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("a post cannot be deleted while it is being published", async () => {
    const postId = await postWithTargets(wsA, [connA]);
    await db.query("update public.post_targets set status = 'publishing' where post_id = $1", [postId]);
    try {
      await as(db, user(alice), async (q) => {
        expect((await q.query("delete from public.posts where id = $1", [postId])).rowCount).toBe(0);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("rescheduling a failed target re-arms it with a fresh idempotency key", async () => {
    const postId = await postWithTargets(wsA, [connA], "scheduled", new Date(Date.now() - 60_000).toISOString());
    const before = (await db.query("select idempotency_key from public.post_targets where post_id = $1", [postId])).rows[0].idempotency_key;
    await db.query("update public.post_targets set status = 'failed', attempts = 3, last_error = 'boom' where post_id = $1", [postId]);
    try {
      await as(db, user(alice), async (q) => {
        await q.query("update public.posts set publish_at = now() where id = $1", [postId]);
        const { rows } = await q.query("select status, attempts, last_error, idempotency_key from public.post_targets where post_id = $1", [postId]);
        expect(rows[0]).toMatchObject({ status: "scheduled", attempts: 0, last_error: null });
        expect(rows[0].idempotency_key).not.toBe(before);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });
});

describe("editing an unsent post", () => {
  const edit = `select public.save_post_edit($1, (select updated_at from public.posts where id = $1), $2, null, 'text', 'public', $3::jsonb, $4::uuid[], $5) as removed`;
  const file = (ws: string, name: string) => ({
    storage_path: `${ws}/uploads/${name}`, kind: "image", mime_type: "image/png", size_bytes: 10,
  });

  it("saves content, files, accounts and the schedule together", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const postId = await postWithTargets(wsA, [connA], "scheduled", future);
    await db.query(
      `insert into public.post_media (post_id, storage_path, kind, mime_type, size_bytes, position, alt_text)
       values ($1, $2, 'image', 'image/png', 10, 0, 'kept'), ($1, $3, 'image', 'image/png', 10, 1, null)`,
      [postId, `${wsA}/uploads/keep.png`, `${wsA}/uploads/drop.png`],
    );
    try {
      await as(db, user(alice), async (q) => {
        const later = new Date(Date.now() + 7_200_000).toISOString();
        const media = JSON.stringify([file(wsA, "new.png"), file(wsA, "keep.png")]);
        const { rows } = await q.query<{ removed: string[] }>(edit, [postId, "changed", media, [connA2], later]);
        expect(rows[0]!.removed).toEqual([`${wsA}/uploads/drop.png`]);
        const post = await q.query("select caption, status, publish_at from public.posts where id = $1", [postId]);
        expect(post.rows[0]).toMatchObject({ caption: "changed", status: "scheduled" });
        expect(new Date(post.rows[0].publish_at).toISOString()).toBe(later);
        const targets = await q.query("select connection_id, status from public.post_targets where post_id = $1", [postId]);
        expect(targets.rows).toEqual([{ connection_id: connA2, status: "scheduled" }]);
        const files = await q.query(
          "select storage_path, position, alt_text from public.post_media where post_id = $1 order by position",
          [postId],
        );
        expect(files.rows).toEqual([
          { storage_path: `${wsA}/uploads/new.png`, position: 0, alt_text: null },
          { storage_path: `${wsA}/uploads/keep.png`, position: 1, alt_text: "kept" },
        ]);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("saving without a time leaves the post a draft", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const postId = await postWithTargets(wsA, [connA], "scheduled", future);
    try {
      await as(db, user(alice), async (q) => {
        await q.query(edit, [postId, "later", "[]", [connA], null]);
        const post = await q.query("select status from public.posts where id = $1", [postId]);
        expect(post.rows[0].status).toBe("draft");
        const targets = await q.query("select status from public.post_targets where post_id = $1", [postId]);
        expect(targets.rows).toEqual([{ status: "draft" }]);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("a post that has started going out is refused and its schedule is left alone", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const postId = await postWithTargets(wsA, [connA, connA2], "scheduled", past);
    await db.query("update public.post_targets set status = 'publishing' where post_id = $1 and connection_id = $2", [postId, connA]);
    try {
      await as(db, user(alice), async (q) => {
        await rejects(q, edit, [postId, "too late", "[]", [connA2], null], /post_not_editable/);
        const post = await q.query("select caption, status from public.posts where id = $1", [postId]);
        expect(post.rows[0]).toEqual({ caption: "hello", status: "scheduled" });
        const targets = await q.query("select status from public.post_targets where post_id = $1 order by status", [postId]);
        expect(targets.rows.map((r) => r.status).sort()).toEqual(["publishing", "scheduled"]);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("a save from an out-of-date copy is refused, so it cannot overwrite a newer save", async () => {
    const postId = await postWithTargets(wsA, [connA]);
    try {
      await as(db, user(alice), async (q) => {
        await rejects(
          q,
          "select public.save_post_edit($1, $2, 'stale', null, 'text', 'public', '[]'::jsonb, $3::uuid[], null)",
          [postId, new Date(Date.now() - 86_400_000).toISOString(), [connA]],
          /post_changed/,
        );
        const post = await q.query("select caption from public.posts where id = $1", [postId]);
        expect(post.rows[0].caption).toBe("hello");
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("another workspace's member cannot edit the post, or attach another workspace's account or files", async () => {
    const postId = await postWithTargets(wsA, [connA]);
    try {
      await as(db, user(bob), (q) => rejects(q, edit, [postId, "mine now", "[]", [], null], /post_not_found/));
      await as(db, anon, (q) => rejects(q, edit, [postId, "mine now", "[]", [], null], /permission denied/));
      await as(db, user(alice), async (q) => {
        await rejects(q, edit, [postId, "x", "[]", [connB], null], /not connected to this workspace/);
        await rejects(q, edit, [postId, "x", JSON.stringify([file(wsB, "theirs.png")]), [connA], null], /workspace folder/);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });

  it("the worker cannot claim a post while an edit holds it", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const postId = await postWithTargets(wsA, [connA, connA2], "scheduled", past);
    try {
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: alice, role: "authenticated" })]);
      // The edit is open: it has locked the post and its targets and not committed yet.
      await db.query(edit, [postId, "mid-edit", "[]", [connA, connA2], past]);
      await other.query("begin");
      await other.query("set local role service_role");
      const claimed = await other.query("select id from public.claim_due_targets(50) where post_id = $1", [postId]);
      expect(claimed.rowCount).toBe(0);
      await other.query("rollback");
      await db.query("rollback");
    } finally {
      await db.query("rollback").catch(() => undefined);
      await other.query("rollback").catch(() => undefined);
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });
});

describe("publish worker claims", () => {
  it("only the service role can claim work", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "select * from public.claim_due_targets(10)", [], /permission denied/);
      await rejects(q, "select public.fail_stale_targets()", [], /permission denied/);
    });
  });

  it("claims due targets once, skips future, draft and cancelled ones", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const due = await postWithTargets(wsA, [connA, connA2], "scheduled", past);
    const later = await postWithTargets(wsA, [connA], "scheduled", future);
    const draft = await postWithTargets(wsA, [connA], "draft", past);
    try {
      await asService(db, async (q) => {
        const first = await q.query("select post_id, status, attempts from public.claim_due_targets(50)");
        expect(first.rows.filter((r) => [later, draft].includes(r.post_id))).toEqual([]);
        const mine = first.rows.filter((r) => r.post_id === due);
        expect(mine).toHaveLength(2);
        expect(mine.every((r) => r.status === "publishing" && r.attempts === 1)).toBe(true);
        const second = await q.query("select post_id from public.claim_due_targets(50) where post_id = $1", [due]);
        expect(second.rowCount).toBe(0);
      });
    } finally {
      await db.query("delete from public.posts where id = any($1)", [[due, later, draft]]);
    }
  });

  it("two workers racing never claim the same target", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const posts: string[] = [];
    for (let i = 0; i < 4; i++) posts.push(await postWithTargets(wsA, [connA, connA2], "scheduled", past));
    try {
      await db.query("begin");
      await other.query("begin");
      await db.query("set local role service_role");
      await other.query("set local role service_role");
      const [a, b] = await Promise.all([
        db.query<{ id: string; post_id: string }>("select id, post_id from public.claim_due_targets(5)"),
        other.query<{ id: string; post_id: string }>("select id, post_id from public.claim_due_targets(5)"),
      ]);
      const ids = [...a.rows, ...b.rows].filter((r) => posts.includes(r.post_id)).map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
      await db.query("rollback");
      await other.query("rollback");
    } finally {
      await db.query("delete from public.posts where id = any($1)", [posts]);
    }
  });

  it("a target stuck mid-publish fails instead of retrying, so it cannot post twice", async () => {
    const postId = await postWithTargets(wsA, [connA], "scheduled", new Date(Date.now() - 3_600_000).toISOString());
    await db.query(
      "update public.post_targets set status = 'publishing', claimed_at = now() - interval '1 hour' where post_id = $1",
      [postId],
    );
    try {
      await asService(db, async (q) => {
        expect((await q.query("select public.fail_stale_targets() as n")).rows[0].n).toBeGreaterThanOrEqual(1);
        const { rows } = await q.query("select status, error_code from public.post_targets where post_id = $1", [postId]);
        expect(rows[0]).toEqual({ status: "failed", error_code: "outcome_unknown" });
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [postId]);
    }
  });
});

describe("AI usage limit", () => {
  const record = "select public.record_ai_request($1, 'caption', $2) as allowed";

  it("counts requests up to the daily limit, then refuses without counting", async () => {
    await as(db, user(alice), async (q) => {
      for (let i = 0; i < 3; i++) {
        expect((await q.query(record, [wsA, 3])).rows[0].allowed).toBe(true);
      }
      expect((await q.query(record, [wsA, 3])).rows[0].allowed).toBe(false);
      const usage = await q.query("select requests from public.ai_usage where workspace_id = $1", [wsA]);
      expect(usage.rows).toEqual([{ requests: 3 }]);
    });
  });

  it("a limit below one allows nothing", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query(record, [wsA, 0])).rows[0].allowed).toBe(false);
    });
  });

  it("only members can count against a workspace, and nobody can edit the count directly", async () => {
    await as(db, user(bob), (q) => rejects(q, record, [wsA, 3], /not a member/));
    await as(db, anon, (q) => rejects(q, record, [wsA, 3], /permission denied/));
    await as(db, user(alice), async (q) => {
      await q.query(record, [wsA, 3]);
      await rejects(q, "update public.ai_usage set requests = 0 where workspace_id = $1", [wsA], /permission denied/);
      await rejects(q, "delete from public.ai_usage where workspace_id = $1", [wsA], /permission denied/);
    });
    await as(db, user(bob), async (q) => {
      const seen = await q.query("select 1 from public.ai_usage where workspace_id = $1", [wsA]);
      expect(seen.rowCount).toBe(0);
    });
  });
});

describe("media", () => {
  it("members store media only under their own workspace folder", async () => {
    await as(db, user(alice), async (q) => {
      await q.query("insert into storage.objects (bucket_id, name) values ('post-media', $1)", [`${wsA}/p/clip.mp4`]);
      await rejects(q, "insert into storage.objects (bucket_id, name) values ('post-media', $1)", [`${wsB}/p/clip.mp4`], /row-level security/);
      await rejects(q, "insert into storage.objects (bucket_id, name) values ('post-media', 'not-a-uuid/clip.mp4')", [], /row-level security/);
    });
  });

  it("media rows must point into the post's workspace folder", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query<{ id: string }>("insert into public.posts (workspace_id) values ($1) returning id", [wsA]);
      await q.query(
        "insert into public.post_media (post_id, storage_path, kind, mime_type, size_bytes) values ($1, $2, 'video', 'video/mp4', 10)",
        [rows[0]!.id, `${wsA}/x/clip.mp4`],
      );
      await rejects(q, "insert into public.post_media (post_id, storage_path, kind, mime_type, size_bytes) values ($1, $2, 'video', 'video/mp4', 10)",
          [rows[0]!.id, `${wsB}/x/clip.mp4`], /workspace folder/);
    });
  });
});
