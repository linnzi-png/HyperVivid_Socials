import { describe, expect, it } from "vitest";
import { isEditable, planChanges } from "./post-edit";

describe("isEditable", () => {
  it("allows drafts and scheduled posts nobody has started sending", () => {
    expect(isEditable("draft", [])).toBe(true);
    expect(isEditable("draft", ["draft", "draft"])).toBe(true);
    expect(isEditable("scheduled", ["scheduled"])).toBe(true);
  });

  it.each(["publishing", "processing", "published", "failed", "cancelled"])("blocks a post with a %s account", (status) => {
    expect(isEditable("scheduled", ["scheduled", status])).toBe(false);
  });

  it("blocks cancelled posts", () => {
    expect(isEditable("cancelled", [])).toBe(false);
  });
});

describe("planChanges", () => {
  it("adds what is new and removes what is gone", () => {
    expect(planChanges(["a", "b"], ["b", "c"])).toEqual({ add: ["c"], remove: ["a"] });
  });

  it("does nothing when both sides match, in any order", () => {
    expect(planChanges(["a", "b"], ["b", "a"])).toEqual({ add: [], remove: [] });
  });

  it("ignores duplicates", () => {
    expect(planChanges(["a", "a"], ["b", "b"])).toEqual({ add: ["b"], remove: ["a"] });
  });
});
