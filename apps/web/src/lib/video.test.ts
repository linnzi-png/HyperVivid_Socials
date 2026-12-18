import { describe, expect, it } from "vitest";
import { slideStyle } from "./carousel";
import {
  MAX_SCENES,
  SCENE_BODY_MAX,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
  formatFor,
  frameCount,
  layoutScene,
  lineMotion,
  sceneAt,
  sceneSeconds,
  sceneTimes,
  tidyScenes,
  videoSeconds,
} from "./video";

// Every character is half its font size wide: enough to make wrapping predictable.
const measure = (text: string, font: string) => text.length * (Number(/(\d+)px/.exec(font)?.[1]) / 2);
const fonts = { display: "Display", sans: "Sans" };

describe("tidyScenes", () => {
  it("drops empty scenes, flattens line breaks and keeps at most eight", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ heading: `Point ${i}`, body: "one\ntwo" }));
    const tidy = tidyScenes([{ heading: " ", body: "" }, ...many]);
    expect(tidy).toHaveLength(MAX_SCENES);
    expect(tidy[0]).toEqual({ heading: "Point 0", body: "one two" });
  });

  it("cuts a body that is too long for one screen and marks the cut", () => {
    const [scene] = tidyScenes([{ heading: "", body: "x".repeat(400) }]);
    expect([...scene!.body]).toHaveLength(SCENE_BODY_MAX);
    expect(scene!.body.endsWith("…")).toBe(true);
  });
});

describe("scene timing", () => {
  it("keeps a short scene up for the minimum and a long one for no more than the maximum", () => {
    expect(sceneSeconds({ heading: "Stop.", body: "" })).toBe(2.5);
    expect(sceneSeconds({ heading: "", body: Array(40).fill("word").join(" ") })).toBe(7);
  });

  it("gives more words more time", () => {
    // 14 words: 1.2 + 14 / 2.8 = 6.2 seconds.
    expect(sceneSeconds({ heading: "Four words right here", body: "and ten more words follow in the body of it" })).toBe(6.2);
  });

  it("runs scenes back to back", () => {
    const times = sceneTimes([{ heading: "Stop.", body: "" }, { heading: "Four words right here", body: "and ten more words follow in the body of it" }]);
    expect(times).toEqual([{ start: 0, end: 2.5 }, { start: 2.5, end: 8.7 }]);
    expect(videoSeconds(times)).toBe(8.7);
    expect(frameCount(8.7)).toBe(261);
  });

  it("never makes a video shorter than the networks take, and none from no scenes", () => {
    expect(videoSeconds([{ start: 0, end: 2.5 }])).toBe(3);
    expect(videoSeconds([])).toBe(0);
  });

  it("finds the scene on screen and holds the last one past the end", () => {
    const times = [{ start: 0, end: 2.5 }, { start: 2.5, end: 8.7 }];
    expect(sceneAt(times, 1)).toEqual({ index: 0, into: 1, left: 1.5 });
    const second = sceneAt(times, 2.5);
    expect(second?.index).toBe(1);
    expect(second?.into).toBe(0);
    expect(second?.left).toBeCloseTo(6.2);
    expect(sceneAt(times, 20)).toEqual({ index: 1, into: 17.5, left: 0 });
    expect(sceneAt([], 1)).toBeNull();
  });
});

describe("lineMotion", () => {
  it("starts hidden and low, and ends fully shown in place", () => {
    expect(lineMotion(0, 0, 5, false)).toEqual({ alpha: 0, rise: 48 });
    expect(lineMotion(0, 1, 5, false)).toEqual({ alpha: 1, rise: 0 });
  });

  it("brings later lines in later", () => {
    expect(lineMotion(3, 0.2, 5, false).alpha).toBe(0);
    expect(lineMotion(0, 0.2, 5, false).alpha).toBeGreaterThan(0.5);
  });

  it("fades a scene out before the next, but holds the last scene", () => {
    expect(lineMotion(0, 3, 0.15, false).alpha).toBeCloseTo(0.5);
    expect(lineMotion(0, 3, 0, true).alpha).toBe(1);
  });
});

describe("layoutScene", () => {
  const style = slideStyle("midnight");

  it("keeps every line inside the part of the screen the apps leave clear", () => {
    const layout = layoutScene(measure, { heading: "Five resume mistakes that cost interviews", body: "Most are fixed in ten minutes. Here is how to spot each one." }, { index: 0, style, fonts });
    expect(layout.fits).toBe(true);
    expect(layout.lines.length).toBeGreaterThan(2);
    for (const line of layout.lines) {
      expect(line.x).toBe(96);
      expect(line.x + measure(line.text, line.font)).toBeLessThanOrEqual(VIDEO_WIDTH - 168);
      expect(line.y).toBeGreaterThan(260);
      expect(line.y).toBeLessThan(VIDEO_HEIGHT - 440);
    }
  });

  it("brings lines in from the top down, with the heading before the body", () => {
    const layout = layoutScene(measure, { heading: "Heading", body: "Body" }, { index: 1, style, fonts });
    expect(layout.lines.map((l) => [l.text, l.order])).toEqual([["Heading", 1], ["Body", 3]]);
    expect(layout.lines[0]!.y).toBeLessThan(layout.lines[1]!.y);
  });

  it("sets the hook larger than later scenes", () => {
    const size = (index: number) => Number(/(\d+)px/.exec(layoutScene(measure, { heading: "Hook", body: "" }, { index, style, fonts }).lines[0]!.font)![1]);
    expect(size(0)).toBe(112);
    expect(size(1)).toBe(92);
  });

  it("uses the creator's accent when it is a color, and the design's when it is not", () => {
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, accent: "#FF0000" }).accent).toBe("#ff0000");
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, accent: "red" }).accent).toBe(style.accent);
  });

  it("shows a footer only when one is given", () => {
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts }).footer).toBeNull();
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, footer: " @me " }).footer?.text).toBe("@me");
  });

  it("says when the words cannot fit", () => {
    const layout = layoutScene(measure, { heading: "word ".repeat(60).trim(), body: "word ".repeat(200).trim() }, { index: 1, style, fonts });
    expect(layout.fits).toBe(false);
  });
});

describe("formatFor", () => {
  it("makes a video for TikTok and YouTube and a carousel for the rest", () => {
    expect(["tiktok", "youtube", "linkedin", "instagram", "facebook"].map(formatFor)).toEqual(["video", "video", "carousel", "carousel", "carousel"]);
  });
});
