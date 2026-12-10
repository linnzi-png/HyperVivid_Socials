import { describe, expect, it } from "vitest";
import { editError, isEditable } from "./post-edit";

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

describe("editError", () => {
  it("says the post has started going out when the database refuses the edit", () => {
    expect(editError({ code: "P0001", message: "post_not_editable" })).toMatch(/already started going out/);
  });

  it("asks the person to reload when the post changed after they opened it", () => {
    expect(editError({ code: "P0001", message: "post_changed" })).toMatch(/Reload the page/);
  });

  it("says the post was not found when it is missing or belongs to another workspace", () => {
    expect(editError({ code: "P0002", message: "post_not_found" })).toBe("That post was not found.");
  });

  it("tells the person nothing was changed for any other failure", () => {
    expect(editError({ message: "connection reset" })).toMatch(/Nothing was changed/);
    expect(editError({})).toMatch(/Nothing was changed/);
  });
});
