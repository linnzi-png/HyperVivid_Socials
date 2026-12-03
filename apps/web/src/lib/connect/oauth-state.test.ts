import { describe, expect, it } from "vitest";
import { newAttempt, parse, pkceChallenge, serialize, stateMatches } from "./oauth-state";

describe("OAuth connect state", () => {
  it("round-trips through the cookie value", () => {
    const attempt = newAttempt("tiktok");
    expect(parse(serialize(attempt))).toEqual(attempt);
  });

  it("only accepts the same state for the same network", () => {
    const attempt = newAttempt("youtube");
    expect(stateMatches(attempt, "youtube", attempt.state)).toBe(true);
    expect(stateMatches(attempt, "tiktok", attempt.state)).toBe(false);
    expect(stateMatches(attempt, "youtube", `${attempt.state}x`)).toBe(false);
    expect(stateMatches(attempt, "youtube", null)).toBe(false);
    expect(stateMatches(null, "youtube", attempt.state)).toBe(false);
  });

  it("ignores garbage cookies", () => {
    expect(parse("not-json")).toBeNull();
    expect(parse(Buffer.from('{"network":1}').toString("base64url"))).toBeNull();
    expect(parse(undefined)).toBeNull();
  });

  it("computes the RFC 7636 S256 challenge", async () => {
    // Test vector from RFC 7636, appendix B.
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});
