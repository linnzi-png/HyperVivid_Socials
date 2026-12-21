import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addEditor, anon, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let erin: string; // an editor in Alice's workspace
let wsA: string;
let wsB: string;
let campaignA: string;
let campaignB: string;

/** Expects `sql` to fail with `pattern`, inside a savepoint so the transaction stays usable. */
async function rejects(q: Db, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  await q.query("savepoint expect_fail");
  await expect(q.query(sql, params)).rejects.toThrow(pattern);
  await q.query("rollback to savepoint expect_fail");
}

async function campaign(ws: string, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.campaigns (workspace_id, name, starts_on, ends_on) values ($1, $2, '2026-12-01', '2026-12-31') returning id",
    [ws, name],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  erin = await createUser(db, "Erin");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  await addEditor(db, wsA, erin);
  campaignA = await campaign(wsA, "Alice launch");
  campaignB = await campaign(wsB, "Bob launch");
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob, erin]]);
  await db.end();
});

describe("campaigns", () => {
  it("members see their own workspace's campaigns, never another's", async () => {
    const rows = await as(db, user(alice), async (q) => (await q.query("select id from public.campaigns")).rows);
    expect(rows.map((r) => r.id)).toEqual([campaignA]);
  });

  it("signed-out visitors see nothing", async () => {
    await as(db, anon, async (q) => {
      await rejects(q, "select * from public.campaigns", [], /permission denied/);
      await rejects(q, "select * from public.content_ideas", [], /permission denied/);
    });
  });

  it("a creator makes one in their workspace and is recorded as its creator", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query(
        "insert into public.campaigns (workspace_id, name, goal, starts_on, ends_on, color) values ($1, 'Spring', 'More sign-ups', '2027-03-01', '2027-03-31', '#5b3dff') returning created_by",
        [wsA],
      );
      expect(rows[0]!.created_by).toBe(alice);
    });
  });

  it("nobody can make one in a workspace they don't belong to", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(
        q,
        "insert into public.campaigns (workspace_id, name, starts_on, ends_on) values ($1, 'Sneaky', '2027-01-01', '2027-01-02')",
        [wsB],
        /row-level security/,
      );
    });
  });

  it("can't end before it starts", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(
        q,
        "insert into public.campaigns (workspace_id, name, starts_on, ends_on) values ($1, 'Backwards', '2027-01-02', '2027-01-01')",
        [wsA],
        /campaigns_dates_in_order/,
      );
    });
  });

  it("can't be changed or deleted from outside its workspace", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("update public.campaigns set name = 'Mine now' where id = $1", [campaignA])).rowCount).toBe(0);
      expect((await q.query("delete from public.campaigns where id = $1", [campaignA])).rowCount).toBe(0);
    });
  });

  it("can't be moved to another workspace", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "update public.campaigns set workspace_id = $2 where id = $1", [campaignA, wsB], /permission denied/);
    });
  });
});

describe("campaign links", () => {
  it("a member can give a campaign an https link, and change it", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query(
        "insert into public.campaigns (workspace_id, name, starts_on, ends_on, link) values ($1, 'Linked', '2027-02-01', '2027-02-28', 'https://example.com') returning id, link",
        [wsA],
      );
      expect(rows[0]!.link).toBe("https://example.com");
      const changed = await q.query("update public.campaigns set link = 'https://example.com/start' where id = $1 returning link", [rows[0]!.id]);
      expect(changed.rows[0]!.link).toBe("https://example.com/start");
    });
  });

  it("a link has to be an https address with no spaces", async () => {
    await as(db, user(alice), async (q) => {
      for (const bad of ["http://example.com", "example.com", "javascript:alert(1)", "https://exa mple.com"]) {
        await rejects(q, "update public.campaigns set link = $2 where id = $1", [campaignA, bad], /campaigns_link_shape/);
      }
    });
  });
});

describe("posts in campaigns", () => {
  it("a post can join a campaign in its own workspace", async () => {
    await as(db, user(alice), async (q) => {
      const { rows } = await q.query<{ id: string }>(
        "insert into public.posts (workspace_id, caption, campaign_id) values ($1, 'launch day', $2) returning id",
        [wsA, campaignA],
      );
      const linked = await q.query("select campaign_id from public.posts where id = $1", [rows[0]!.id]);
      expect(linked.rows[0]!.campaign_id).toBe(campaignA);
    });
  });

  it("a post can't join another workspace's campaign", async () => {
    await as(db, user(alice), async (q) => {
      await rejects(q, "insert into public.posts (workspace_id, caption, campaign_id) values ($1, 'x', $2)", [wsA, campaignB], /posts_campaign_fkey/);
    });
  });

  it("deleting a campaign keeps its posts and ideas, without a campaign", async () => {
    await as(db, user(alice), async (q) => {
      const post = await q.query<{ id: string }>(
        "insert into public.posts (workspace_id, caption, campaign_id) values ($1, 'kept', $2) returning id",
        [wsA, campaignA],
      );
      const idea = await q.query<{ id: string }>(
        "insert into public.content_ideas (workspace_id, campaign_id, title) values ($1, $2, 'kept idea') returning id",
        [wsA, campaignA],
      );
      await q.query("delete from public.campaigns where id = $1", [campaignA]);
      const after = await q.query("select workspace_id, campaign_id from public.posts where id = $1", [post.rows[0]!.id]);
      expect(after.rows).toEqual([{ workspace_id: wsA, campaign_id: null }]);
      const ideaAfter = await q.query("select workspace_id, campaign_id from public.content_ideas where id = $1", [idea.rows[0]!.id]);
      expect(ideaAfter.rows).toEqual([{ workspace_id: wsA, campaign_id: null }]);
    });
  });
});

describe("ideas", () => {
  it("a creator saves an idea, turns it into a post, and the link survives", async () => {
    await as(db, user(alice), async (q) => {
      const idea = await q.query<{ id: string; status: string; created_by: string }>(
        "insert into public.content_ideas (workspace_id, title, notes) values ($1, 'Three mistakes', 'from year one') returning id, status, created_by",
        [wsA],
      );
      expect(idea.rows[0]).toMatchObject({ status: "open", created_by: alice });
      const post = await q.query<{ id: string }>("insert into public.posts (workspace_id, caption) values ($1, 'Three mistakes') returning id", [wsA]);
      await q.query("update public.content_ideas set status = 'used', post_id = $2 where id = $1", [idea.rows[0]!.id, post.rows[0]!.id]);
      await q.query("delete from public.posts where id = $1", [post.rows[0]!.id]);
      const after = await q.query("select status, post_id, workspace_id from public.content_ideas where id = $1", [idea.rows[0]!.id]);
      expect(after.rows).toEqual([{ status: "used", post_id: null, workspace_id: wsA }]);
    });
  });

  it("an idea can't point at another workspace's campaign or post", async () => {
    const { rows } = await db.query<{ id: string }>("insert into public.posts (workspace_id, caption) values ($1, 'bob post') returning id", [wsB]);
    try {
      await as(db, user(alice), async (q) => {
        await rejects(q, "insert into public.content_ideas (workspace_id, campaign_id, title) values ($1, $2, 'x')", [wsA, campaignB], /content_ideas_campaign_fkey/);
        const idea = await q.query<{ id: string }>("insert into public.content_ideas (workspace_id, title) values ($1, 'mine') returning id", [wsA]);
        await rejects(q, "update public.content_ideas set post_id = $2 where id = $1", [idea.rows[0]!.id, rows[0]!.id], /content_ideas_post_fkey/);
      });
    } finally {
      await db.query("delete from public.posts where id = $1", [rows[0]!.id]);
    }
  });

  it("members of a workspace share its ideas; outsiders can't read or change them", async () => {
    const { rows } = await db.query<{ id: string }>("insert into public.content_ideas (workspace_id, title) values ($1, 'shared') returning id", [wsA]);
    const id = rows[0]!.id;
    try {
      await as(db, user(erin), async (q) => {
        expect((await q.query("update public.content_ideas set status = 'dropped' where id = $1", [id])).rowCount).toBe(1);
      });
      await as(db, user(bob), async (q) => {
        expect((await q.query("select id from public.content_ideas where id = $1", [id])).rowCount).toBe(0);
        expect((await q.query("delete from public.content_ideas where id = $1", [id])).rowCount).toBe(0);
      });
    } finally {
      await db.query("delete from public.content_ideas where id = $1", [id]);
    }
  });
});

describe("weekly posting goal", () => {
  it("starts at three posts a week", async () => {
    const { rows } = await db.query("select weekly_post_goal from public.workspaces where id = $1", [wsA]);
    expect(rows[0]!.weekly_post_goal).toBe(3);
  });

  it("the owner can change it, within sensible bounds", async () => {
    await as(db, user(alice), async (q) => {
      expect((await q.query("update public.workspaces set weekly_post_goal = 5 where id = $1", [wsA])).rowCount).toBe(1);
      await rejects(q, "update public.workspaces set weekly_post_goal = 0 where id = $1", [wsA], /weekly_post_goal/);
    });
  });

  it("an editor and an outsider can't change it", async () => {
    for (const who of [erin, bob]) {
      await as(db, user(who), async (q) => {
        expect((await q.query("update public.workspaces set weekly_post_goal = 9 where id = $1", [wsA])).rowCount).toBe(0);
      });
    }
  });
});
