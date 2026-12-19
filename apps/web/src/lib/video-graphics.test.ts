import { describe, expect, it } from "vitest";
import { SCENE_ICONS, countText, pop, sceneIcon, sceneIcons, sweep } from "./video-graphics";

describe("scene icons", () => {
  it("has distinct ids and only stroke paths that start with a move", () => {
    expect(new Set(SCENE_ICONS.map((i) => i.id)).size).toBe(SCENE_ICONS.length);
    for (const icon of SCENE_ICONS) for (const path of icon.paths) expect(path).toMatch(/^M[\d.]/);
  });

  it("falls back to the spark for an id it does not know", () => {
    expect(sceneIcon("nope").id).toBe("spark");
    expect(sceneIcon("chart").id).toBe("chart");
  });

  it("picks the icon a scene's own words call for, the earliest word winning", () => {
    const icons = sceneIcons([
      { heading: "5 *careers* that fit you", body: "" },
      { heading: "Rewrite your *resume* for the job", body: "" },
      { heading: "What does it *pay*?", body: "" },
    ]);
    expect(icons).toEqual(["briefcase", "document", "money"]);
  });

  it("matches the start of a word only", () => {
    expect(sceneIcons([{ heading: "Apply", body: "" }, { heading: "Pay rise", body: "" }])[0]).not.toBe("money");
  });

  it("gives the hook a spark and the closing ask an arrow when their words call for nothing", () => {
    const icons = sceneIcons([{ heading: "Zzz", body: "" }, { heading: "Qqq", body: "" }, { heading: "Xxx", body: "" }]);
    expect(icons[0]).toBe("spark");
    expect(icons[2]).toBe("arrow");
  });

  it("never repeats an icon in two scenes in a row", () => {
    const icons = sceneIcons(Array.from({ length: 8 }, () => ({ heading: "Your career", body: "" })));
    icons.forEach((id, i) => expect(id).not.toBe(icons[i - 1]));
  });
});

describe("countText", () => {
  it("counts a small whole number up and keeps what is around it", () => {
    expect(countText("5", 0)).toBe("0");
    expect(countText("5", 1)).toBe("5");
    expect(countText("$40", 0.5)).toBe("$20");
    expect(countText("80%", 2)).toBe("80%");
  });

  it("leaves words, years and written-out numbers as they are", () => {
    for (const word of ["careers", "2026", "1,000", "3.5", "9-to-5"]) expect(countText(word, 0.3)).toBe(word);
  });
});

describe("pop", () => {
  it("starts at nothing, overshoots and settles at full size", () => {
    expect(pop(0)).toBeCloseTo(0);
    expect(pop(1)).toBeCloseTo(1);
    expect(pop(0.7)).toBeGreaterThan(1);
  });
});

describe("sweep", () => {
  it("covers nothing in the middle of a scene", () => {
    expect(sweep(1, 1, 1, false)).toBeNull();
  });

  it("closes from the left at the end of a scene and opens to the right at the start of the next", () => {
    expect(sweep(0, 3, 0.11, false)).toEqual({ from: 0, to: 0.5 });
    expect(sweep(1, 0.16, 3, false)).toEqual({ from: 0.5, to: 1 });
  });

  it("does not open the first scene or close the last", () => {
    expect(sweep(0, 0.1, 3, false)).toBeNull();
    expect(sweep(3, 3, 0.1, true)).toBeNull();
  });
});
