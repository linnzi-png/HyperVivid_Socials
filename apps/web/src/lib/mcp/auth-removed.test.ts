import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  user: { data: { user: { id: "user-1" } as { id: string } | null }, error: null as { message: string } | null },
  throws: false,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getClaims: async () => ({ data: { claims: { sub: "user-1", role: "authenticated", is_anonymous: false } }, error: null }),
      getUser: async () => {
        if (state.throws) throw new Error("network");
        return state.user;
      },
    },
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: { role: "owner", workspaces: { id: "ws-1", name: "Studio", time_zone: "America/New_York" } }, error: null }),
      };
      return query;
    },
  }),
}));

import { authenticate } from "./auth";

describe("authenticate after the person removed the app", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_x");
    state.user = { data: { user: { id: "user-1" } }, error: null };
    state.throws = false;
  });

  it("lets in a token whose access still stands", async () => {
    const session = await authenticate("Bearer good.token.here");
    expect(session?.userId).toBe("user-1");
    expect(session?.workspace).toEqual({ id: "ws-1", name: "Studio", timeZone: "America/New_York" });
  });

  it("turns away a token that is still unexpired but whose access was removed", async () => {
    state.user = { data: { user: null }, error: { message: "Session from session_id claim in JWT does not exist" } };
    expect(await authenticate("Bearer good.token.here")).toBeNull();
  });

  it("turns away a token that Supabase answers for with a different person", async () => {
    state.user = { data: { user: { id: "someone-else" } }, error: null };
    expect(await authenticate("Bearer good.token.here")).toBeNull();
  });

  it("turns the caller away when the check itself cannot be made", async () => {
    state.throws = true;
    expect(await authenticate("Bearer good.token.here")).toBeNull();
  });
});
