import { describe, expect, it } from "vitest";
import { addDays, campaignPhase, coversDay, dayKey, goalStreak, monthGrid, postState, startOfWeek, weeklyCounts } from "./planner";

// Noon keeps these dates on the same calendar day in any time zone the tests run in.
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);

describe("weeks", () => {
  it("start on Monday", () => {
    expect(dayKey(startOfWeek(at(2026, 12, 9)))).toBe("2026-12-07"); // a Wednesday
    expect(dayKey(startOfWeek(at(2026, 12, 7)))).toBe("2026-12-07"); // a Monday
    expect(dayKey(startOfWeek(at(2026, 12, 13)))).toBe("2026-12-07"); // a Sunday
  });

  it("move by whole days across a month end", () => {
    expect(dayKey(addDays(at(2026, 12, 30), 3))).toBe("2027-01-02");
  });
});

describe("monthGrid", () => {
  it("covers the whole month in full Monday-to-Sunday weeks", () => {
    const grid = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(grid.every((week) => week.length === 7)).toBe(true);
    expect(dayKey(grid[0]![0]!)).toBe("2026-11-30");
    expect(dayKey(grid.at(-1)![6]!)).toBe("2027-01-03");
    expect(grid).toHaveLength(5);
  });

  it("doesn't add an empty week when the month ends on a Sunday", () => {
    const grid = monthGrid(2026, 4); // May 2026 ends on Sunday the 31st
    expect(dayKey(grid.at(-1)![6]!)).toBe("2026-05-31");
  });
});

describe("weeklyCounts", () => {
  it("counts by week, oldest first, and ignores anything outside the window", () => {
    const now = at(2026, 12, 9);
    const times = [at(2026, 12, 7), at(2026, 12, 9), at(2026, 12, 6), at(2026, 11, 24), at(2026, 10, 1), at(2026, 12, 20)];
    expect(weeklyCounts(times, now, 3)).toEqual([1, 1, 2]);
  });
});

describe("goalStreak", () => {
  it("counts finished weeks that met the goal", () => {
    expect(goalStreak([0, 3, 4, 1], 3)).toBe(2);
  });

  it("adds the current week once it has met the goal", () => {
    expect(goalStreak([0, 3, 4, 3], 3)).toBe(3);
  });

  it("stops at the first week that fell short", () => {
    expect(goalStreak([5, 5, 2, 3, 0], 3)).toBe(1);
    expect(goalStreak([5, 5, 2, 0], 3)).toBe(0);
  });

  it("is zero with no history", () => {
    expect(goalStreak([], 3)).toBe(0);
  });
});

describe("campaign days", () => {
  const campaign = { startsOn: "2026-12-05", endsOn: "2026-12-12" };

  it("covers its first and last day", () => {
    expect(coversDay(campaign, "2026-12-05")).toBe(true);
    expect(coversDay(campaign, "2026-12-12")).toBe(true);
    expect(coversDay(campaign, "2026-12-13")).toBe(false);
  });

  it("knows where it stands today", () => {
    expect(campaignPhase(campaign, "2026-12-04")).toBe("upcoming");
    expect(campaignPhase(campaign, "2026-12-12")).toBe("running");
    expect(campaignPhase(campaign, "2026-12-13")).toBe("finished");
  });
});

describe("postState", () => {
  it("follows the post while it is a draft or cancelled", () => {
    expect(postState("draft", ["draft"])).toBe("draft");
    expect(postState("cancelled", ["published"])).toBe("cancelled");
  });

  it("is published once any account has it", () => {
    expect(postState("scheduled", ["failed", "published"])).toBe("published");
  });

  it("is failed only when no account can still succeed", () => {
    expect(postState("scheduled", ["failed", "cancelled"])).toBe("failed");
    expect(postState("scheduled", ["failed", "scheduled"])).toBe("scheduled");
    expect(postState("scheduled", [])).toBe("scheduled");
  });
});
