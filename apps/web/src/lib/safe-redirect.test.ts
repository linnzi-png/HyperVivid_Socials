import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-redirect";

describe("safeNext", () => {
  it("keeps same-site paths", () => expect(safeNext("/compose?x=1")).toBe("/compose?x=1"));
  it("rejects other sites and odd forms", () => {
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "evil", "", null, undefined]) {
      expect(safeNext(bad)).toBe("/home");
    }
  });
});
