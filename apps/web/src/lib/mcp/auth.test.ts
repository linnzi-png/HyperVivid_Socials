import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { authenticate, bearerToken } from "./auth";

describe("bearerToken", () => {
  it("reads the token from a Bearer header", () => {
    expect(bearerToken("Bearer abc.def-ghi_jkl")).toBe("abc.def-ghi_jkl");
    expect(bearerToken("bearer   abc")).toBe("abc");
  });

  it("returns null for anything else", () => {
    for (const header of [null, "", "Basic abc", "Bearer", "Bearer a b", "Bearer a\nb", "abc"]) {
      expect(bearerToken(header)).toBeNull();
    }
  });
});

describe("authenticate", () => {
  it("turns away a request without a token before touching anything else", async () => {
    expect(await authenticate(null)).toBeNull();
    expect(await authenticate("Basic abc")).toBeNull();
  });

  it("treats something that only looks like a token as a bad token", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_x");
    expect(await authenticate("Bearer abc.def.ghi")).toBeNull();
    vi.unstubAllEnvs();
  });
});
