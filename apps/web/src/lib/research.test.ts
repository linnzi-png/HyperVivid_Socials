import { describe, expect, it } from "vitest";
import {
  cleanQueries,
  competitors,
  isStandout,
  reach,
  RESEARCH_GAP_MS,
  RESEARCH_RETRY_MS,
  researchAllowed,
  researchErrorText,
  topPosts,
  type CompetitorPost,
} from "./research";

const post = (over: Partial<CompetitorPost>): CompetitorPost => ({
  id: "p",
  title: "A video",
  url: "https://www.youtube.com/watch?v=p",
  publishedAt: "2026-12-01T10:00:00Z",
  views: 100,
  likes: null,
  comments: null,
  authorId: "UCa",
  authorName: "A",
  authorFollowers: 1000,
  ...over,
});

describe("researchAllowed", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("allows the first look", () => {
    expect(researchAllowed(null, "resume tips", now)).toBe(true);
  });

  it("refuses a second look within two minutes, whatever the subject", () => {
    const last = { attemptedAt: ago(RESEARCH_RETRY_MS - 1000), researchedAt: null, topic: "resume tips" };
    expect(researchAllowed(last, "cover letters", now)).toBe(false);
  });

  it("makes the same subject wait a day after a look that worked", () => {
    const recent = { attemptedAt: ago(3_600_000), researchedAt: ago(3_600_000), topic: "Resume Tips" };
    expect(researchAllowed(recent, " resume tips ", now)).toBe(false);
    const old = { attemptedAt: ago(RESEARCH_GAP_MS), researchedAt: ago(RESEARCH_GAP_MS), topic: "resume tips" };
    expect(researchAllowed(old, "resume tips", now)).toBe(true);
  });

  it("allows a changed subject, or a retry after a failed look", () => {
    const worked = { attemptedAt: ago(3_600_000), researchedAt: ago(3_600_000), topic: "resume tips" };
    expect(researchAllowed(worked, "cover letters", now)).toBe(true);
    const failed = { attemptedAt: ago(RESEARCH_RETRY_MS), researchedAt: null, topic: "resume tips" };
    expect(researchAllowed(failed, "resume tips", now)).toBe(true);
  });
});

describe("cleanQueries", () => {
  it("strips quotes and operators, drops repeats, and keeps two", () => {
    expect(cleanQueries(['"resume tips"', "Resume  Tips", "career change -ads (2026)", "third one"], "resumes")).toEqual([
      "resume tips",
      "career change ads 2026",
    ]);
  });

  it("falls back to the subject when the AI gave nothing usable", () => {
    expect(cleanQueries([], "resume tips for career changers")).toEqual(["resume tips for career changers"]);
    expect(cleanQueries(["a", ""], "resume tips")).toEqual(["resume tips"]);
  });

  it("uses the subject as the second search when the AI gave one", () => {
    expect(cleanQueries(["job hunting advice"], "resume tips")).toEqual(["job hunting advice", "resume tips"]);
  });

  it("cuts long terms to 80 characters", () => {
    expect(cleanQueries(["x".repeat(200)], "resume tips")[0]).toHaveLength(80);
  });
});

describe("reach and standouts", () => {
  it("divides views by followers", () => {
    expect(reach(post({ views: 5000, authorFollowers: 1000 }))).toBe(5);
  });

  it("has no answer without both numbers, or for a tiny account", () => {
    expect(reach(post({ views: null }))).toBeNull();
    expect(reach(post({ authorFollowers: null }))).toBeNull();
    expect(reach(post({ views: 5000, authorFollowers: 99 }))).toBeNull();
  });

  it("marks a post seen at least 3 times its followers and 1,000 times in all", () => {
    expect(isStandout(post({ views: 3000, authorFollowers: 1000 }))).toBe(true);
    expect(isStandout(post({ views: 2999, authorFollowers: 1000 }))).toBe(false);
    expect(isStandout(post({ views: 900, authorFollowers: 100 }))).toBe(false);
    expect(isStandout(post({ views: 90000, authorFollowers: null }))).toBe(false);
  });
});

describe("topPosts and competitors", () => {
  const posts = [
    post({ id: "1", views: 50, authorId: "UCa", authorName: "A" }),
    post({ id: "2", views: 9000, authorId: "UCb", authorName: "B", authorFollowers: null }),
    post({ id: "3", views: null, authorId: "UCa", authorName: "A" }),
    post({ id: "4", views: 700, authorId: "UCc", authorName: null, authorFollowers: 20 }),
  ];

  it("puts the most viewed first and keeps the limit", () => {
    expect(topPosts(posts, 2).map((p) => p.id)).toEqual(["2", "4"]);
    expect(posts.map((p) => p.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("groups posts by account: most posts first, then most views", () => {
    expect(competitors(posts, 8)).toEqual([
      { authorId: "UCa", name: "A", followers: 1000, posts: 2, views: 50, url: "https://www.youtube.com/channel/UCa" },
      { authorId: "UCb", name: "B", followers: null, posts: 1, views: 9000, url: "https://www.youtube.com/channel/UCb" },
      { authorId: "UCc", name: null, followers: 20, posts: 1, views: 700, url: "https://www.youtube.com/channel/UCc" },
    ]);
    expect(competitors(posts, 1)).toHaveLength(1);
  });
});

describe("researchErrorText", () => {
  it("tells the creator what to do", () => {
    expect(researchErrorText("auth_expired")).toMatch(/connect YouTube again/);
    expect(researchErrorText("rate_limited")).toMatch(/midnight Pacific/);
    expect(researchErrorText("workspace_quota")).toMatch(/You've used today's competitor searches/);
    expect(researchErrorText("anything")).toMatch(/Try again in a few minutes/);
  });
});
