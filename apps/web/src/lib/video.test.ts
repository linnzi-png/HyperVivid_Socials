import { describe, expect, it } from "vitest";
import {
  MAX_SCENES,
  SCENE_BODY_MAX,
  SAFE,
  VIDEO_HEIGHT,
  VIDEO_STYLES,
  VIDEO_WIDTH,
  formatFor,
  frameCount,
  headingWords,
  layoutScene,
  lineMotion,
  plainText,
  sceneAt,
  sceneSeconds,
  sceneTimes,
  tidyScenes,
  videoSeconds,
  videoStyle,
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

describe("headingWords", () => {
  it("marks the words between stars and drops the stars", () => {
    expect(headingWords("Stop *guessing* your price")).toEqual([
      { text: "Stop", strong: false },
      { text: "guessing", strong: true },
      { text: "your", strong: false },
      { text: "price", strong: false },
    ]);
    expect(headingWords("*Two words* here").map((w) => w.strong)).toEqual([true, true, false]);
  });

  it("marks the numbers when nothing is starred, and failing those the last word", () => {
    expect(headingWords("5 resume mistakes").filter((w) => w.strong).map((w) => w.text)).toEqual(["5"]);
    expect(headingWords("Feel stuck in your career?").filter((w) => w.strong).map((w) => w.text)).toEqual(["career?"]);
  });

  it("leaves a single word and an unmatched star plain", () => {
    expect(headingWords("Hello")).toEqual([{ text: "Hello", strong: false }]);
    expect(headingWords("Half *open heading").map((w) => w.text)).toEqual(["Half", "open", "heading"]);
  });

  it("gives the words without stars for reading time and screen readers", () => {
    expect(plainText("Stop *guessing*  your price")).toBe("Stop guessing your price");
    expect(sceneSeconds({ heading: "*One* two", body: "" })).toBe(sceneSeconds({ heading: "One two", body: "" }));
  });
});

describe("video styles", () => {
  it("offers six designs with distinct ids and falls back to the first", () => {
    expect(VIDEO_STYLES.map((s) => s.id)).toEqual(["midnight", "paper", "spectrum", "sunset", "forest", "bold"]);
    expect(videoStyle("nope").id).toBe("midnight");
    expect(videoStyle("sunset").backdrop).toBe("beams");
  });
});

describe("layoutScene", () => {
  const style = videoStyle("midnight");
  /** The pieces of text on each line, by their baseline. */
  const rows = (layout: ReturnType<typeof layoutScene>) => {
    const byY = new Map<number, typeof layout.lines>();
    for (const line of layout.lines) byY.set(line.y, [...(byY.get(line.y) ?? []), line]);
    return [...byY.values()];
  };

  it("keeps every word inside the part of the screen the apps leave clear", () => {
    const layout = layoutScene(measure, { heading: "Five resume mistakes that cost interviews", body: "Most are fixed in ten minutes. Here is how to spot each one." }, { index: 0, total: 3, style, fonts });
    expect(layout.fits).toBe(true);
    expect(layout.lines.length).toBeGreaterThan(6);
    for (const line of layout.lines) {
      expect(line.x).toBeGreaterThanOrEqual(SAFE.side);
      expect(line.x + measure(line.text, line.font)).toBeLessThanOrEqual(VIDEO_WIDTH - SAFE.side);
      expect(line.y).toBeGreaterThan(SAFE.top);
      expect(line.y).toBeLessThan(VIDEO_HEIGHT - SAFE.bottom);
    }
  });

  it("centers every line on the screen", () => {
    const layout = layoutScene(measure, { heading: "Five resume mistakes that cost interviews", body: "Most are fixed in ten minutes." }, { index: 1, total: 3, style, fonts });
    for (const row of rows(layout)) {
      const left = row[0]!.x;
      const end = row.at(-1)!;
      const right = end.x + measure(end.text, end.font);
      expect(Math.abs((left + right) / 2 - VIDEO_WIDTH / 2)).toBeLessThanOrEqual(1);
    }
    expect(layout.bar!.x + layout.bar!.width / 2).toBe(VIDEO_WIDTH / 2);
  });

  it("brings heading words in one by one, then the body", () => {
    const layout = layoutScene(measure, { heading: "One two", body: "Body" }, { index: 0, style, fonts });
    expect(layout.lines.map((l) => [l.text, l.order])).toEqual([["One", 1], ["two", 1.6], ["Body", 4]]);
    expect(layout.lines[0]!.x).toBeLessThan(layout.lines[1]!.x);
    expect(layout.lines[1]!.y).toBeLessThan(layout.lines[2]!.y);
  });

  it("shows the starred words in the accent color and the rest in the heading color", () => {
    const layout = layoutScene(measure, { heading: "Stop *guessing* now", body: "" }, { index: 0, style, fonts, accent: "#ff0000" });
    expect(layout.lines.map((l) => l.color)).toEqual([style.heading, "#ff0000", style.heading]);
  });

  it("numbers the scenes between the hook and the closing ask", () => {
    const kicker = (index: number) => layoutScene(measure, { heading: "A b", body: "" }, { index, total: 4, style, fonts }).kicker?.text ?? null;
    expect([0, 1, 2, 3].map(kicker)).toEqual([null, "01", "02", null]);
  });

  it("sets the hook larger than later scenes", () => {
    const size = (index: number) => Number(/(\d+)px/.exec(layoutScene(measure, { heading: "Hook", body: "" }, { index, style, fonts }).lines[0]!.font)![1]);
    expect(size(0)).toBe(116);
    expect(size(1)).toBe(96);
  });

  it("shrinks a heading whose longest word is wider than the screen", () => {
    const layout = layoutScene(measure, { heading: "Supercalifragilistic", body: "" }, { index: 0, style, fonts });
    const word = layout.lines[0]!;
    expect(measure(word.text, word.font)).toBeLessThanOrEqual(VIDEO_WIDTH - SAFE.side * 2);
  });

  it("uses the creator's accent when it is a color, and the design's when it is not", () => {
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, accent: "#FF0000" }).accent).toBe("#ff0000");
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, accent: "red" }).accent).toBe(style.accent);
  });

  it("carries the design's backdrop and second color", () => {
    const layout = layoutScene(measure, { heading: "A", body: "" }, { index: 0, style: videoStyle("spectrum"), fonts });
    expect([layout.backdrop, layout.second]).toEqual(["rings", "#22d3ee"]);
  });

  it("shows a centered footer only when one is given", () => {
    expect(layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts }).footer).toBeNull();
    const footer = layoutScene(measure, { heading: "A", body: "" }, { index: 0, style, fonts, footer: " @me " }).footer!;
    expect(footer.text).toBe("@me");
    expect(footer.x + measure(footer.text, footer.font) / 2).toBe(VIDEO_WIDTH / 2);
    // Above the apps' own caption, and below every line of the scene.
    expect(footer.y).toBeLessThan(VIDEO_HEIGHT - SAFE.bottom);
    const full = layoutScene(measure, { heading: "word ".repeat(12).trim(), body: "word ".repeat(30).trim() }, { index: 0, style, fonts, footer: "@me" });
    expect(Math.max(...full.lines.map((l) => l.y))).toBeLessThan(full.footer!.y - 40);
  });

  it("says when the words cannot fit", () => {
    const layout = layoutScene(measure, { heading: "word ".repeat(60).trim(), body: "word ".repeat(200).trim() }, { index: 1, style, fonts });
    expect(layout.fits).toBe(false);
  });

  it("says a word wider than the screen at the smallest size does not fit", () => {
    const layout = layoutScene(measure, { heading: "a".repeat(40), body: "" }, { index: 0, style, fonts });
    expect(layout.fits).toBe(false);
  });
});

describe("formatFor", () => {
  it("makes a video for TikTok and YouTube and a carousel for the rest", () => {
    expect(["tiktok", "youtube", "linkedin", "instagram", "facebook"].map(formatFor)).toEqual(["video", "video", "carousel", "carousel", "carousel"]);
  });
});

describe("layoutScene with graphics", () => {
  const style = videoStyle("midnight");
  const scene = { heading: "Stop *guessing* your price", body: "Look at three competitors first." };

  it("puts an icon badge above the words in place of the bar, inside the clear part of the screen", () => {
    const layout = layoutScene(measure, scene, { index: 1, total: 4, style, fonts, icon: "money" });
    expect(layout.bar).toBeNull();
    expect(layout.icon).toMatchObject({ id: "money", x: VIDEO_WIDTH / 2 });
    const top = Math.min(...layout.lines.map((l) => l.y));
    expect(layout.icon!.y + layout.icon!.radius).toBeLessThan(top - 40);
    expect(layout.kicker!.y).toBeLessThan(layout.icon!.y - layout.icon!.radius);
    expect(layout.kicker!.y).toBeGreaterThan(SAFE.top);
    expect(layout.fits).toBe(true);
  });

  it("says how wide the accent words are, for the highlight under them, and nothing for the rest", () => {
    const layout = layoutScene(measure, scene, { index: 0, total: 4, style, fonts, icon: "money" });
    const word = layout.lines.find((l) => l.text === "guessing")!;
    expect(word.strong).toEqual({ width: measure("guessing", word.font), size: Number(/(\d+)px/.exec(word.font)![1]) });
    expect(layout.lines.find((l) => l.text === "Stop")!.strong).toBeUndefined();
  });

  it("keeps the bar and no icon when graphics are off", () => {
    const layout = layoutScene(measure, scene, { index: 0, total: 4, style, fonts });
    expect(layout.icon).toBeNull();
    expect(layout.bar).not.toBeNull();
    expect(layout.lines.every((l) => l.strong === undefined)).toBe(true);
  });
});
