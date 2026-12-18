import { describe, expect, it } from "vitest";
import { musicNotes } from "./video-music";

describe("musicNotes", () => {
  it("writes nothing for no music or no time", () => {
    expect(musicNotes("none", 20)).toEqual([]);
    expect(musicNotes("calm", 0)).toEqual([]);
  });

  it("starts on a C major chord over a low C", () => {
    const first = musicNotes("calm", 10).filter((n) => n.start === 0);
    expect(first.filter((n) => n.voice === "pad").map((n) => n.hz)).toEqual([261.63, 329.63, 392]);
    expect(first.find((n) => n.voice === "bass")?.hz).toBe(130.81);
  });

  it("changes chord every bar: 3.33 seconds when calm, 2.22 when upbeat", () => {
    const starts = (mood: "calm" | "upbeat") => [...new Set(musicNotes(mood, 9).filter((n) => n.voice === "bass").map((n) => Math.round(n.start * 100) / 100))];
    expect(starts("calm")).toEqual([0, 3.33, 6.67]);
    expect(starts("upbeat")).toEqual([0, 2.22, 4.44, 6.67, 8.89]);
  });

  it("gives only the upbeat mood a drum, on every beat", () => {
    expect(musicNotes("calm", 10).some((n) => n.voice === "kick")).toBe(false);
    const kicks = musicNotes("upbeat", 2.2).filter((n) => n.voice === "kick");
    expect(kicks.map((n) => Math.round(n.start * 1000) / 1000)).toEqual([0, 0.556, 1.111, 1.667]);
  });

  it("starts no note after the video ends and keeps every level quiet enough to mix", () => {
    for (const mood of ["calm", "upbeat"] as const) {
      const notes = musicNotes(mood, 17.3);
      expect(notes.length).toBeGreaterThan(10);
      expect(notes.every((n) => n.start >= 0 && n.start < 17.3)).toBe(true);
      expect(notes.every((n) => n.level > 0 && n.level <= 0.5)).toBe(true);
    }
  });
});
