import { describe, expect, it } from "vitest";
import {
  commentsSummaryDue,
  formatCount,
  formatRate,
  mostViewed,
  newestComments,
  newestFirst,
  statsErrorText,
  summarizeAccount,
  syncAllowed,
  syncIsStale,
  type CommentStat,
  type PostStat,
} from "./stats";

function post(id: string, numbers: Partial<PostStat> = {}): PostStat {
  return {
    id,
    connectionId: "c1",
    network: "youtube",
    title: `Post ${id}`,
    url: null,
    publishedAt: null,
    views: null,
    likes: null,
    comments: null,
    shares: null,
    ...numbers,
  };
}

describe("summarizeAccount", () => {
  it("adds up the numbers and finds the best post", () => {
    const summary = summarizeAccount([
      post("a", { views: 100, likes: 10, comments: 2, shares: 1 }),
      post("b", { views: 900, likes: 50, comments: 10, shares: 7 }),
      post("c", { views: 200, likes: 20 }),
    ]);
    expect(summary).toMatchObject({ posts: 3, views: 1200, likes: 80, comments: 12, shares: 8, averageViews: 400 });
    expect(summary.best?.id).toBe("b");
    // 900 against an average of 150 for the other two.
    expect(summary.bestVsRest).toBe(6);
    expect(summary.engagementRate).toBe(100 / 1200);
  });

  it("leaves out what cannot be worked out", () => {
    expect(summarizeAccount([])).toEqual({
      posts: 0,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      averageViews: null,
      engagementRate: null,
      best: null,
      bestVsRest: null,
    });
    const two = summarizeAccount([post("a", { views: 10 }), post("b", { views: 30 })]);
    expect(two.best?.id).toBe("b");
    expect(two.bestVsRest).toBeNull();
    const noViews = summarizeAccount([post("a", { views: 0, likes: 3 }), post("b", { views: 0 }), post("c")]);
    expect(noViews.best).toBeNull();
    expect(noViews.engagementRate).toBeNull();
    expect(noViews.averageViews).toBe(0);
  });

  it("does not count interactions on posts with no views in the rate", () => {
    const summary = summarizeAccount([post("a", { views: 100, likes: 10 }), post("b", { likes: 500 })]);
    expect(summary.engagementRate).toBe(0.1);
    expect(summary.likes).toBe(510);
  });
});

describe("ordering", () => {
  it("puts the newest first and undated posts last", () => {
    const sorted = newestFirst([post("old", { publishedAt: "2026-01-01T00:00:00Z" }), post("none"), post("new", { publishedAt: "2026-12-01T00:00:00Z" })]);
    expect(sorted.map((p) => p.id)).toEqual(["new", "old", "none"]);
  });

  it("puts the most viewed first and posts without a count last", () => {
    expect(mostViewed([post("none"), post("zero", { views: 0 }), post("big", { views: 9 })]).map((p) => p.id)).toEqual(["big", "zero", "none"]);
  });
});

describe("formatting", () => {
  it("shortens big numbers", () => {
    expect([0, 950, 1000, 1240, 34_500, 123_456, 999_949, 999_950, 5_640_000].map(formatCount)).toEqual([
      "0",
      "950",
      "1K",
      "1.2K",
      "34.5K",
      "123K",
      "1000K",
      "1M",
      "5.6M",
    ]);
    expect(formatCount(null)).toBe("–");
  });

  it("shows a rate as a percentage", () => {
    expect([0, 0.0834, 0.1, 0.256].map(formatRate)).toEqual(["0%", "8.3%", "10%", "26%"]);
    expect(formatRate(null)).toBe("–");
  });

  it("explains a failed read in plain words", () => {
    expect(statsErrorText("auth_expired", "TikTok")).toBe("TikTok signed this account out. Reconnect it on the Accounts page.");
    expect(statsErrorText("anything_else", "YouTube")).toBe("Couldn't read the numbers from YouTube. Try again later.");
  });
});

describe("when to read again", () => {
  const now = new Date("2026-12-13T12:00:00Z");

  it("waits ten minutes between tries", () => {
    expect(syncAllowed(null, now)).toBe(true);
    expect(syncAllowed("2026-12-13T11:51:00Z", now)).toBe(false);
    expect(syncAllowed("2026-12-13T11:50:00Z", now)).toBe(true);
  });

  it("reads by itself the first time and after six hours", () => {
    expect(syncIsStale(undefined, now)).toBe(true);
    const account = { followers: 1, error: null, commentsReadAt: null, commentsSummary: null };
    expect(syncIsStale({ ...account, syncedAt: "2026-12-13T07:00:00Z", attemptedAt: "2026-12-13T07:00:00Z" }, now)).toBe(false);
    expect(syncIsStale({ ...account, syncedAt: "2026-12-13T06:00:00Z", attemptedAt: "2026-12-13T06:00:00Z" }, now)).toBe(true);
    // A failed try a moment ago is not repeated straight away.
    expect(syncIsStale({ ...account, syncedAt: null, attemptedAt: "2026-12-13T11:55:00Z" }, now)).toBe(false);
    expect(syncIsStale({ ...account, syncedAt: null, attemptedAt: "2026-12-13T11:00:00Z" }, now)).toBe(true);
  });
});

describe("comments", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const state = { count: 8, key: "new", summaryKey: "old", summarizedAt: "2026-12-16T11:00:00Z" };

  it("asks for a summary the first time there are enough comments", () => {
    expect(commentsSummaryDue({ count: 5, key: "k", summaryKey: null, summarizedAt: null }, now)).toBe(true);
    expect(commentsSummaryDue({ count: 4, key: "k", summaryKey: null, summarizedAt: null }, now)).toBe(false);
  });

  it("never summarizes the same comments twice", () => {
    expect(commentsSummaryDue({ ...state, summaryKey: "new" }, now)).toBe(false);
  });

  it("waits a day before summarizing again, even when new comments came in", () => {
    expect(commentsSummaryDue(state, now)).toBe(true);
    expect(commentsSummaryDue({ ...state, summarizedAt: "2026-12-16T12:00:00Z" }, now)).toBe(true);
    expect(commentsSummaryDue({ ...state, summarizedAt: "2026-12-16T12:01:00Z" }, now)).toBe(false);
  });

  it("puts the newest comment first and undated ones last", () => {
    const comment = (id: string, publishedAt: string | null): CommentStat => ({
      id,
      connectionId: "c",
      body: "text",
      likes: null,
      publishedAt,
      postTitle: null,
      postUrl: null,
    });
    const list = [comment("old", "2026-12-01T10:00:00Z"), comment("none", null), comment("new", "2026-12-10T10:00:00Z")];
    expect(newestComments(list).map((c) => c.id)).toEqual(["new", "old", "none"]);
    expect(list.map((c) => c.id)).toEqual(["old", "none", "new"]);
  });
});
