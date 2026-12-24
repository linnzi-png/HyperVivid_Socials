import { describe, expect, it } from "vitest";
import { bareHandle, formatPostTime } from "./local-time";

describe("formatPostTime", () => {
  it("shows the time in the reader's zone, not UTC", () => {
    const iso = "2026-12-24T23:18:00Z";
    expect(formatPostTime(iso, "America/New_York", "en-US")).toBe("Dec 24, 2026, 6:18 PM");
    expect(formatPostTime(iso, "UTC", "en-US")).toBe("Dec 24, 2026, 11:18 PM");
  });

  it("moves the date when the zone is on another day", () => {
    expect(formatPostTime("2026-12-25T02:00:00Z", "America/Los_Angeles", "en-US")).toBe("Dec 24, 2026, 6:00 PM");
  });

  it("gives nothing for a time it cannot read", () => {
    expect(formatPostTime("not a time")).toBe("");
  });
});

describe("bareHandle", () => {
  it("drops an @ the network already added", () => {
    expect(bareHandle("@hypervividstudios")).toBe("hypervividstudios");
    expect(bareHandle("hypervividstudios")).toBe("hypervividstudios");
    expect(bareHandle(" @@name ")).toBe("name");
  });
});
