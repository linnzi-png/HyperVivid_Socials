import { describe, expect, it } from "vitest";
import { formatSlotTime, queueError, slotsByDay, type PostingSlot } from "./queue";

const slot = (weekday: number, time: string): PostingSlot => ({ id: `${weekday}-${time}`, connectionId: "c", weekday, time });

describe("formatSlotTime", () => {
  it.each([
    ["00:00", "12:00 AM"],
    ["09:05:00", "9:05 AM"],
    ["12:00", "12:00 PM"],
    ["18:30", "6:30 PM"],
    ["23:59", "11:59 PM"],
  ])("%s reads as %s", (time, expected) => {
    expect(formatSlotTime(time)).toBe(expected);
  });
});

describe("slotsByDay", () => {
  it("starts the week on Monday, ends on Sunday, sorts each day and skips empty days", () => {
    const days = slotsByDay([slot(0, "10:00"), slot(1, "18:00"), slot(1, "09:00"), slot(5, "12:00")]);
    expect(days.map((d) => [d.label, d.slots.map((s) => s.time)])).toEqual([
      ["Monday", ["09:00", "18:00"]],
      ["Friday", ["12:00"]],
      ["Sunday", ["10:00"]],
    ]);
  });
});

describe("queueError", () => {
  it("names the cause the database gave", () => {
    expect(queueError({ message: "no_posting_times" })).toMatch(/^None of the accounts you picked has posting times yet/);
    expect(queueError({ message: "queue_full" })).toMatch(/^Every posting time for the next year is taken/);
    expect(queueError({ message: "too_many_slots" })).toBe("An account can have up to 70 posting times. Remove one first.");
    expect(queueError({ code: "23505", message: "duplicate key value" })).toBe("That posting time is already there.");
  });

  it("falls back to a plain retry message", () => {
    expect(queueError({ message: "connection reset" })).toBe("Couldn't save that. Try again.");
  });
});
