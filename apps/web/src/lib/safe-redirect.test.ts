import { describe, expect, it } from "vitest";
import { landingPath, safeNext } from "./safe-redirect";

describe("safeNext", () => {
  it("keeps same-site paths", () => expect(safeNext("/compose?x=1")).toBe("/compose?x=1"));
  it("rejects other sites and odd forms", () => {
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "evil", "", null, undefined]) {
      expect(safeNext(bad)).toBe("/home");
    }
  });
});

describe("landingPath", () => {
  const consent = "/oauth/consent?authorization_id=abc";
  it("uses the remembered page when the address only says Home", () => {
    expect(landingPath("/home", consent)).toBe(consent);
    expect(landingPath(null, consent)).toBe(consent);
  });
  it("lets a page named in the address win", () => expect(landingPath("/compose", consent)).toBe("/compose"));
  it("falls back to Home, and never leaves the site", () => {
    expect(landingPath(null, undefined)).toBe("/home");
    expect(landingPath("/home", "https://evil.test")).toBe("/home");
    expect(landingPath("//evil.test", "//evil.test")).toBe("/home");
  });
});
