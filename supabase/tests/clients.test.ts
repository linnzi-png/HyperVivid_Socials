import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addEditor, as, connect, createUser, type Db, user, workspaceOf } from "./support/db";

let db: Db;
let alice: string;
let bob: string;
let erin: string; // an editor in Alice's workspace
let wsA: string;
let wsB: string;
let account: string; // Alice's
let bobAccount: string;
let acme: string; // Alice's client
let bobClient: string;

async function connection(ws: string, remoteId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.social_connections (workspace_id, network, account_kind, remote_id, display_name)
     values ($1, 'linkedin', 'personal', $2, 'Account') returning id`,
    [ws, remoteId],
  );
  return rows[0]!.id;
}

async function client(ws: string, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>("insert into public.brands (workspace_id, name) values ($1, $2) returning id", [ws, name]);
  return rows[0]!.id;
}

async function clientOf(id: string): Promise<string | null> {
  const { rows } = await db.query<{ brand_id: string | null }>("select brand_id from public.social_connections where id = $1", [id]);
  return rows[0]!.brand_id;
}

beforeAll(async () => {
  db = await connect();
  alice = await createUser(db, "Alice");
  bob = await createUser(db, "Bob");
  erin = await createUser(db, "Erin");
  wsA = await workspaceOf(db, alice);
  wsB = await workspaceOf(db, bob);
  await addEditor(db, wsA, erin);
  account = await connection(wsA, "li-alice-clients");
  bobAccount = await connection(wsB, "li-bob-clients");
  acme = await client(wsA, "Acme Clients Test");
  bobClient = await client(wsB, "Bob Clients Test");
});

afterAll(async () => {
  await db.query("delete from auth.users where id = any($1)", [[alice, bob, erin]]);
  await db.end();
});

describe("client groups", () => {
  it("a member puts an account under a client and takes it out again", async () => {
    await as(db, user(erin), async (q) => {
      expect((await q.query("update public.social_connections set brand_id = $1 where id = $2", [acme, account])).rowCount).toBe(1);
      expect((await q.query("select brand_id from public.social_connections where id = $1", [account])).rows).toEqual([{ brand_id: acme }]);
      expect((await q.query("update public.social_connections set brand_id = null where id = $1", [account])).rowCount).toBe(1);
      expect((await q.query("select brand_id from public.social_connections where id = $1", [account])).rows).toEqual([{ brand_id: null }]);
    });
  });

  it("an account cannot go under another workspace's client", async () => {
    await as(db, user(alice), async (q) => {
      await expect(q.query("update public.social_connections set brand_id = $1 where id = $2", [bobClient, account])).rejects.toThrow(
        /client_not_in_workspace/,
      );
    });
  });

  it("an outsider cannot move someone else's account", async () => {
    await as(db, user(bob), async (q) => {
      expect((await q.query("update public.social_connections set brand_id = $1 where id = $2", [bobClient, account])).rowCount).toBe(0);
    });
    expect(await clientOf(account)).toBeNull();
  });

  it("a member can change the client and nothing else on an account", async () => {
    await as(db, user(alice), async (q) => {
      await expect(q.query("update public.social_connections set display_name = 'Renamed' where id = $1", [account])).rejects.toThrow(
        /permission denied/,
      );
    });
    await as(db, user(alice), async (q) => {
      await expect(q.query("update public.social_connections set workspace_id = $1 where id = $2", [wsB, account])).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it("removing a client leaves its accounts connected, under no client", async () => {
    const temp = await client(wsA, "Short Lived Clients Test");
    await db.query("update public.social_connections set brand_id = $1 where id = $2", [temp, account]);
    expect(await clientOf(account)).toBe(temp);
    await as(db, user(alice), async (q) => {
      expect((await q.query("delete from public.brands where id = $1", [temp])).rowCount).toBe(1);
      expect((await q.query("select brand_id from public.social_connections where id = $1", [account])).rows).toEqual([{ brand_id: null }]);
    });
    await db.query("delete from public.brands where id = $1", [temp]);
    expect(await clientOf(account)).toBeNull();
    expect(await clientOf(bobAccount)).toBeNull();
  });
});
