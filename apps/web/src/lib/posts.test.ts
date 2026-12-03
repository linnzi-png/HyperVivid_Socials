import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { summarize } = await import("./posts");

const post = (status: "draft" | "scheduled" | "cancelled", targets: string[]) => ({
  id: "p",
  caption: "",
  title: null,
  status,
  publishAt: null,
  createdAt: "",
  mediaCount: 0,
  targets: targets.map((s, i) => ({
    id: String(i),
    network: "tiktok" as const,
    status: s as never,
    accountName: null,
    lastError: null,
    remoteUrl: null,
    publishedAt: null,
    nextCheckAt: null,
  })),
});

describe("summarize", () => {
  it("reads the post's overall state from its targets", () => {
    expect(summarize(post("draft", ["draft"])).label).toBe("Draft");
    expect(summarize(post("scheduled", ["scheduled", "scheduled"])).label).toBe("Scheduled");
    expect(summarize(post("scheduled", ["published", "processing"])).label).toBe("Publishing");
    expect(summarize(post("scheduled", ["published", "published"])).label).toBe("Published");
    expect(summarize(post("scheduled", ["published", "failed"])).label).toBe("Partly published");
    expect(summarize(post("scheduled", ["failed"])).label).toBe("Failed");
    expect(summarize(post("cancelled", ["cancelled"])).label).toBe("Cancelled");
  });
});
