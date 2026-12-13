import { describe, expect, it } from "vitest";
import { composeDraftKey, isEmptyDraft, parseComposeDraft, type ComposeDraft } from "./compose-draft";

const known = { workspaceId: "ws1", accountIds: ["a1", "a2"], campaignIds: ["c1"] };

function draft(over: Partial<ComposeDraft> = {}): ComposeDraft {
  return {
    v: 1,
    caption: "Hello",
    title: "",
    visibility: "public",
    connectionIds: ["a1"],
    campaignId: "c1",
    mode: "queue",
    at: "2026-12-14T09:00",
    uploads: [],
    ...over,
  };
}

describe("composeDraftKey", () => {
  it("is separate for each workspace", () => {
    expect(composeDraftKey("ws1")).toBe("amplivid:compose-draft:ws1");
  });
});

describe("parseComposeDraft", () => {
  it("returns the draft as it was kept", () => {
    expect(parseComposeDraft(JSON.stringify(draft()), known)).toEqual(draft());
  });

  it("returns null when nothing was kept", () => {
    expect(parseComposeDraft(null, known)).toBeNull();
    expect(parseComposeDraft("", known)).toBeNull();
  });

  it("returns null for text that isn't a draft", () => {
    expect(parseComposeDraft("{not json", known)).toBeNull();
    expect(parseComposeDraft(JSON.stringify({ v: 2, caption: "x" }), known)).toBeNull();
    expect(parseComposeDraft(JSON.stringify({ ...draft(), mode: "later" }), known)).toBeNull();
  });

  it("drops accounts and campaigns that no longer exist", () => {
    const kept = parseComposeDraft(JSON.stringify(draft({ connectionIds: ["a1", "gone"], campaignId: "gone" })), known);
    expect(kept?.connectionIds).toEqual(["a1"]);
    expect(kept?.campaignId).toBe("");
  });

  it("drops files from another workspace and keeps this one's", () => {
    const media = { kind: "image" as const, mimeType: "image/png", sizeBytes: 10 };
    const kept = parseComposeDraft(
      JSON.stringify(
        draft({
          uploads: [
            { key: "k1", name: "mine.png", media: { ...media, path: "ws1/uploads/k1.png" } },
            { key: "k2", name: "theirs.png", media: { ...media, path: "ws2/uploads/k2.png" } },
          ],
        }),
      ),
      known,
    );
    expect(kept?.uploads.map((u) => u.name)).toEqual(["mine.png"]);
  });

  it("returns null for a draft with no words, title or files", () => {
    expect(parseComposeDraft(JSON.stringify(draft({ caption: "  " })), known)).toBeNull();
  });
});

describe("isEmptyDraft", () => {
  it("counts a title or a file as something to keep", () => {
    expect(isEmptyDraft({ caption: "", title: "My video", uploads: [] })).toBe(false);
    expect(isEmptyDraft({ caption: "", title: "", uploads: [] })).toBe(true);
  });
});
