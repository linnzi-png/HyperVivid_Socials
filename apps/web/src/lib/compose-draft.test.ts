import { describe, expect, it } from "vitest";
import { addToDraft, composeDraftKey, isEmptyDraft, parseComposeDraft, type ComposeDraft } from "./compose-draft";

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

describe("addToDraft", () => {
  const idea = "31abd1c2-d684-47b9-a441-76bcb29a4366";
  const video = { key: "k1", name: "Video.mp4", media: { path: "ws1/uploads/k1.mp4", kind: "video" as const, mimeType: "video/mp4", sizeBytes: 10 } };
  const made = { caption: "Made caption", title: "Made title", uploads: [video], campaignId: "c1", ideaId: idea, connectionIds: ["a2"] };

  it("starts a post with everything that was made when none is kept", () => {
    expect(addToDraft(null, made, ["a1", "a2"])).toEqual({
      v: 1,
      caption: "Made caption",
      title: "Made title",
      visibility: "public",
      connectionIds: ["a2"],
      campaignId: "c1",
      mode: "now",
      at: "",
      uploads: [video],
      ideaId: idea,
    });
  });

  it("picks the first account only when the maker did not say which accounts suit", () => {
    expect(addToDraft(null, { ...made, connectionIds: undefined }, ["a1", "a2"]).connectionIds).toEqual(["a1"]);
  });

  it("picks no account when none of the connected ones suits what was made", () => {
    expect(addToDraft(null, { ...made, connectionIds: [] }, ["a1", "a2"]).connectionIds).toEqual([]);
  });

  it("adds files to a kept post without replacing its words, accounts or campaign", () => {
    const image = { key: "k0", name: "Photo.jpg", media: { path: "ws1/uploads/k0.jpg", kind: "image" as const, mimeType: "image/jpeg", sizeBytes: 5 } };
    const merged = addToDraft(draft({ title: "Mine", uploads: [image] }), { ...made, campaignId: "c9" }, ["a1"]);
    expect(merged.caption).toBe("Hello");
    expect(merged.title).toBe("Mine");
    expect(merged.connectionIds).toEqual(["a1"]);
    expect(merged.campaignId).toBe("c1");
    expect(merged.mode).toBe("queue");
    expect(merged.uploads).toEqual([image, video]);
    expect(merged.ideaId).toBe(idea);
  });

  it("fills in words a kept post does not have yet", () => {
    const merged = addToDraft(draft({ caption: "  ", campaignId: "" }), made, ["a1"]);
    expect(merged.caption).toBe("Made caption");
    expect(merged.title).toBe("Made title");
    expect(merged.campaignId).toBe("c1");
  });

  it("survives being kept and read back, idea included", () => {
    const kept = JSON.stringify(addToDraft(null, made, ["a1"]));
    expect(parseComposeDraft(kept, known)?.ideaId).toBe(idea);
  });

  it("carries a TikTok sound with the video it was picked for, through being kept and read back", () => {
    const sound = { id: "7584037896080918529", name: "Sunny Side", artist: "The Examples" };
    const kept = JSON.stringify(addToDraft(null, { ...made, tiktokSound: sound }, ["a1"]));
    expect(parseComposeDraft(kept, known)?.tiktokSound).toEqual(sound);
    // A kept post with no files yet takes the sound of the video handed to it.
    expect(addToDraft(draft({ uploads: [] }), { ...made, tiktokSound: sound }, ["a1"]).tiktokSound).toEqual(sound);
  });

  it("does not put a new video's sound on a kept post that already has files", () => {
    const image = { key: "k0", name: "Photo.jpg", media: { path: "ws1/uploads/k0.jpg", kind: "image" as const, mimeType: "image/jpeg", sizeBytes: 5 } };
    const sound = { id: "22", name: "Second", artist: "" };
    expect(addToDraft(draft({ uploads: [image] }), { ...made, tiktokSound: sound }, ["a1"]).tiktokSound).toBeUndefined();
  });
});
