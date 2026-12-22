import { describe, expect, it } from "vitest";
import { cleanClientName, groupByClient, mixesClients, postsSplitByMove, toggleAccount } from "./clients";

const accounts = [
  { id: "a1", clientId: "acme" },
  { id: "a2", clientId: "acme" },
  { id: "b1", clientId: "bolt" },
  { id: "own", clientId: null },
];

describe("mixesClients", () => {
  it("is false for one client, for no client, and for nothing", () => {
    expect(mixesClients([accounts[0]!, accounts[1]!])).toBe(false);
    expect(mixesClients([accounts[3]!])).toBe(false);
    expect(mixesClients([])).toBe(false);
  });

  it("is true for two clients, and for a client with an account under none", () => {
    expect(mixesClients([accounts[0]!, accounts[2]!])).toBe(true);
    expect(mixesClients([accounts[0]!, accounts[3]!])).toBe(true);
  });
});

describe("groupByClient", () => {
  const clients = [
    { id: "bolt", name: "Bolt" },
    { id: "acme", name: "Acme" },
    { id: "empty", name: "Empty" },
  ];

  it("keeps the clients' order, puts no client last and drops empty groups", () => {
    const groups = groupByClient(accounts, clients);
    expect(groups.map((g) => [g.name, g.accounts.map((a) => a.id)])).toEqual([
      ["Bolt", ["b1"]],
      ["Acme", ["a1", "a2"]],
      ["No client", ["own"]],
    ]);
  });

  it("puts an account whose client is gone under no client", () => {
    const groups = groupByClient([{ id: "x", clientId: "gone" }], clients);
    expect(groups).toEqual([{ id: null, name: "No client", accounts: [{ id: "x", clientId: "gone" }] }]);
  });
});

describe("toggleAccount", () => {
  it("adds an account of the same client", () => {
    expect(toggleAccount(["a1"], accounts, "a2", true)).toEqual(["a1", "a2"]);
  });

  it("starts over when the account belongs to another client", () => {
    expect(toggleAccount(["a1", "a2"], accounts, "b1", true)).toEqual(["b1"]);
    expect(toggleAccount(["a1"], accounts, "own", true)).toEqual(["own"]);
    expect(toggleAccount(["own"], accounts, "a1", true)).toEqual(["a1"]);
  });

  it("removes an account and ignores a repeat", () => {
    expect(toggleAccount(["a1", "a2"], accounts, "a1", false)).toEqual(["a2"]);
    expect(toggleAccount(["a1"], accounts, "a1", true)).toEqual(["a1"]);
  });
});

describe("cleanClientName", () => {
  it("trims and joins spaces", () => {
    expect(cleanClientName("  Acme   Bakery ")).toBe("Acme Bakery");
  });

  it("refuses an empty or very long name", () => {
    expect(cleanClientName("   ")).toBeNull();
    expect(cleanClientName("x".repeat(81))).toBeNull();
  });
});

describe("postsSplitByMove", () => {
  const others = [
    { postId: "p1", clientId: "acme" },
    { postId: "p1", clientId: "acme" },
    { postId: "p2", clientId: null },
  ];

  it("counts each post once when the move would split it from its other accounts", () => {
    expect(postsSplitByMove(others, "bolt")).toBe(2);
    expect(postsSplitByMove(others, "acme")).toBe(1);
    expect(postsSplitByMove(others, null)).toBe(1);
  });

  it("is zero when the account posts alone or stays with its group", () => {
    expect(postsSplitByMove([], "bolt")).toBe(0);
    expect(postsSplitByMove([{ postId: "p1", clientId: "acme" }], "acme")).toBe(0);
  });
});
