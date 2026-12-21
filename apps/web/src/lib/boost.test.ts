import { describe, expect, it } from "vitest";
import { BOOST_DAILY_PER_RULE, boostErrorText, describeRule, isHttpsLink, postsToCatch, replyText, ruleInput, ruleError, type BoostCandidate } from "./boost";

const NOW = new Date("2026-12-20T12:00:00Z");
const post = (remoteId: string, extra: Partial<BoostCandidate> = {}): BoostCandidate => ({
  remoteId,
  title: remoteId,
  url: null,
  publishedAt: "2026-12-18T12:00:00Z",
  likes: 0,
  comments: 0,
  ...extra,
});
const NONE = new Set<string>();

describe("which posts a rule catches", () => {
  const likes100 = { metric: "likes", threshold: 100, action: "reply_link" } as const;

  it("catches posts at or past the number, highest first", () => {
    const caught = postsToCatch(likes100, [post("a", { likes: 99 }), post("b", { likes: 100 }), post("c", { likes: 500 })], NONE, NONE, 0, NOW);
    expect(caught.map((p) => [p.remoteId, p.value])).toEqual([["c", 500], ["b", 100]]);
  });

  it("reads the number the rule names", () => {
    const rule = { metric: "comments", threshold: 5, action: "reply_link" } as const;
    expect(postsToCatch(rule, [post("a", { likes: 900, comments: 4 }), post("b", { comments: 5 })], NONE, NONE, 0, NOW).map((p) => p.remoteId)).toEqual(["b"]);
  });

  it("skips a post it caught before, one with no number, one with no date and an old one", () => {
    const posts = [
      post("seen", { likes: 200 }),
      post("hidden", { likes: null }),
      post("undated", { likes: 200, publishedAt: null }),
      post("old", { likes: 200, publishedAt: "2026-11-01T00:00:00Z" }),
    ];
    expect(postsToCatch(likes100, posts, new Set(["seen"]), NONE, 0, NOW)).toEqual([]);
  });

  it("reposts only posts Amplivid published", () => {
    const rule = { metric: "likes", threshold: 100, action: "repost" } as const;
    const posts = [post("ours", { likes: 150 }), post("theirs", { likes: 900 })];
    expect(postsToCatch(rule, posts, NONE, new Set(["ours"]), 0, NOW).map((p) => p.remoteId)).toEqual(["ours"]);
  });

  it("stops at the day's allowance", () => {
    const posts = Array.from({ length: 6 }, (_, i) => post(`p${i}`, { likes: 100 + i }));
    expect(postsToCatch(likes100, posts, NONE, NONE, 0, NOW)).toHaveLength(BOOST_DAILY_PER_RULE);
    expect(postsToCatch(likes100, posts, NONE, NONE, BOOST_DAILY_PER_RULE - 1, NOW).map((p) => p.remoteId)).toEqual(["p5"]);
    expect(postsToCatch(likes100, posts, NONE, NONE, BOOST_DAILY_PER_RULE, NOW)).toEqual([]);
  });
});

describe("rule input", () => {
  const base = { connectionId: "3b241101-e2bb-4255-8caf-4136c566a962", metric: "likes", threshold: 100, automatic: false } as const;

  it("needs an https link for a comment rule", () => {
    expect(ruleInput.safeParse({ ...base, action: "reply_link", message: "More here:" }).success).toBe(false);
    expect(ruleInput.safeParse({ ...base, action: "reply_link", link: "http://example.com" }).success).toBe(false);
    expect(ruleInput.safeParse({ ...base, action: "reply_link", link: "https://example.com/a b" }).success).toBe(false);
    expect(ruleInput.safeParse({ ...base, action: "reply_link", link: " https://example.com/x " }).data?.link).toBe("https://example.com/x");
  });

  it("needs no link for a repost rule, and a whole number of at least 1", () => {
    expect(ruleInput.safeParse({ ...base, action: "repost" }).success).toBe(true);
    expect(ruleInput.safeParse({ ...base, action: "repost", threshold: 0 }).success).toBe(false);
    expect(ruleInput.safeParse({ ...base, action: "repost", threshold: 1.5 }).success).toBe(false);
  });

  it("knows an https link from other things", () => {
    expect(isHttpsLink("https://amplivid.com/x?y=1")).toBe(true);
    expect(isHttpsLink("javascript:alert(1)")).toBe(false);
    expect(isHttpsLink("https://")).toBe(false);
  });
});

describe("words", () => {
  it("builds the comment from the words and the link", () => {
    expect(replyText({ message: " More here: ", link: "https://example.com" })).toBe("More here: https://example.com");
    expect(replyText({ message: "", link: "https://example.com" })).toBe("https://example.com");
  });

  it("describes a rule in one line", () => {
    expect(describeRule({ metric: "likes", threshold: 1000, action: "reply_link", automatic: false })).toBe(
      "When a post reaches 1,000 likes, comment under it with your link, after you say OK.",
    );
    expect(describeRule({ metric: "comments", threshold: 20, action: "repost", automatic: true })).toBe(
      "When a post reaches 20 comments, post it again, by itself.",
    );
  });

  it("explains failures without blaming the creator", () => {
    expect(boostErrorText("outcome_unknown", "YouTube")).toContain("may have gone up anyway");
    expect(boostErrorText("something_else", "YouTube")).toBe("Couldn't do this on YouTube. Try again later.");
    expect(ruleError({ message: "too_many_rules" })).toContain("up to 10 rules");
  });
});
