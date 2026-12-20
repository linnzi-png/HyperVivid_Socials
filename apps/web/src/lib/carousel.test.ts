import { describe, expect, it } from "vitest";
import {
  BODY_MAX,
  HEADING_MAX,
  MAX_SLIDES,
  SLIDE_HEIGHT,
  SLIDE_STYLES,
  SLIDE_WIDTH,
  hexColor,
  layoutSlide,
  slideStyle,
  splitScript,
  tidySlides,
  wrapText,
  type Measure,
} from "./carousel";

/** Every character is as wide as 0.5 of the font size, read from the "NNNpx" in the font. */
const measure: Measure = (text, font) => [...text].length * Number(/(\d+)px/.exec(font)![1]) * 0.5;
const fonts = { display: "Display", sans: "Sans" };

describe("splitScript", () => {
  it("makes one slide per paragraph, with a short first sentence as the heading", () => {
    expect(splitScript("Stop guessing. Plan your week on Sunday.\n\nBatch your filming. It saves hours.")).toEqual([
      { heading: "Stop guessing.", body: "Plan your week on Sunday." },
      { heading: "Batch your filming.", body: "It saves hours." },
    ]);
  });

  it("makes one slide per sentence when the script is a single paragraph", () => {
    expect(splitScript("Hook them fast. Teach one thing. Ask for the follow!")).toEqual([
      { heading: "Hook them fast.", body: "" },
      { heading: "Teach one thing.", body: "" },
      { heading: "Ask for the follow!", body: "" },
    ]);
  });

  it("puts a long opening sentence in the body instead of the heading", () => {
    const long = `${"word ".repeat(30).trim()}.`;
    expect(splitScript(`${long}\n\nShort one.`)[0]).toEqual({ heading: "", body: long });
  });

  it("returns no slides for an empty script and never more than the maximum", () => {
    expect(splitScript("  \n\n ")).toEqual([]);
    const many = Array.from({ length: 14 }, (_, i) => `Point ${i + 1}.`).join("\n\n");
    expect(splitScript(many)).toHaveLength(MAX_SLIDES);
  });
});

describe("tidySlides", () => {
  it("trims, drops empty slides and shortens text that is too long", () => {
    const tidy = tidySlides([
      { heading: "  A   heading ", body: " body " },
      { heading: " ", body: "" },
      { heading: "h".repeat(HEADING_MAX + 10), body: "b".repeat(BODY_MAX + 10) },
    ]);
    expect(tidy).toHaveLength(2);
    expect(tidy[0]).toEqual({ heading: "A heading", body: "body" });
    expect([...tidy[1]!.heading]).toHaveLength(HEADING_MAX);
    expect(tidy[1]!.heading.endsWith("…")).toBe(true);
    expect([...tidy[1]!.body]).toHaveLength(BODY_MAX);
  });
});

describe("hexColor and slideStyle", () => {
  it("accepts six-digit hex colors only", () => {
    expect(hexColor(" #5B3DFF ")).toBe("#5b3dff");
    expect(hexColor("#fff")).toBeNull();
    expect(hexColor("red")).toBeNull();
  });

  it("falls back to the first style for an unknown id", () => {
    expect(slideStyle("paper").id).toBe("paper");
    expect(slideStyle("nope")).toBe(SLIDE_STYLES[0]);
  });
});

describe("wrapText", () => {
  it("breaks at spaces so no line is wider than the limit", () => {
    // 10px font: 5px per character, 50px fits 10 characters.
    expect(wrapText(measure, "one two three four", "400 10px Sans", 50)).toEqual(["one two", "three four"]);
  });

  it("breaks a word that is wider than the line", () => {
    expect(wrapText(measure, "abcdefghijklmnop", "400 10px Sans", 50)).toEqual(["abcdefghij", "klmnop"]);
  });

  it("keeps the creator's own line breaks", () => {
    expect(wrapText(measure, "one\ntwo", "400 10px Sans", 500)).toEqual(["one", "two"]);
  });
});

describe("layoutSlide", () => {
  const style = SLIDE_STYLES[0]!;

  it("keeps every line inside the slide", () => {
    const layout = layoutSlide(measure, { heading: "Plan your week", body: "Batch the filming on one day so the rest is editing." }, { index: 1, total: 5, style, fonts });
    for (const op of layout.text) {
      expect(op.y).toBeGreaterThan(0);
      expect(op.y).toBeLessThanOrEqual(SLIDE_HEIGHT - 96);
      if (op.align === "left") expect(op.x + measure(op.text, op.font)).toBeLessThanOrEqual(SLIDE_WIDTH - 96);
    }
  });

  it("numbers the slide and shows the footer text when there is one", () => {
    const layout = layoutSlide(measure, { heading: "Hi", body: "" }, { index: 2, total: 7, style, footer: "@hypervivid", fonts });
    expect(layout.text.map((op) => op.text)).toEqual(["Hi", "@hypervivid", "3 / 7"]);
    expect(layout.text.at(-1)?.align).toBe("right");
  });

  it("sets the cover heading larger than the other slides", () => {
    const size = (index: number) =>
      Number(/(\d+)px/.exec(layoutSlide(measure, { heading: "Hi", body: "" }, { index, total: 3, style, fonts }).text[0]!.font)![1]);
    expect(size(0)).toBeGreaterThan(size(1));
  });

  it("makes long text smaller so it still fits above the footer", () => {
    const long = { heading: "h ".repeat(40).trim(), body: "word ".repeat(64).trim() };
    // A wide typeface: every character as wide as the font size.
    const wide: Measure = (text, font) => measure(text, font) * 2;
    const layout = layoutSlide(wide, long, { index: 1, total: 3, style, fonts });
    const first = layout.text[0]!;
    expect(Number(/(\d+)px/.exec(first.font)![1])).toBeLessThan(72);
    expect(layout.fits).toBe(true);
    const body = layout.text.filter((op) => op.font.startsWith("400"));
    expect(Math.max(...body.map((op) => op.y))).toBeLessThan(SLIDE_HEIGHT - 96 - 30);
  });

  it("says when the words do not fit even at the smallest size", () => {
    const opts = { index: 1, total: 3, style, fonts };
    const lines = Array.from({ length: 30 }, (_, i) => `Tip ${i + 1}`).join("\n");
    expect(layoutSlide(measure, { heading: "Checklist", body: lines }, opts).fits).toBe(false);
    expect(layoutSlide(measure, { heading: "Checklist", body: "Three short tips." }, opts).fits).toBe(true);
  });

  it("uses the creator's accent color when it is a valid color", () => {
    const opts = { index: 0, total: 1, style, fonts };
    expect(layoutSlide(measure, { heading: "Hi", body: "" }, { ...opts, accent: "#FF0000" }).bar!.color).toBe("#ff0000");
    expect(layoutSlide(measure, { heading: "Hi", body: "" }, { ...opts, accent: "nope" }).bar!.color).toBe(style.accent);
  });

  it("draws no graphics unless an icon is asked for", () => {
    const layout = layoutSlide(measure, { heading: "Hi", body: "" }, { index: 1, total: 3, style, fonts });
    expect(layout.icon).toBeNull();
    expect(layout.glow).toBeNull();
    expect(layout.shapes).toEqual([]);
    expect(layout.bar).not.toBeNull();
  });

  it("puts an icon badge above the text in place of the bar", () => {
    const slide = { heading: "Plan your week", body: "Batch the filming on one day so the rest is editing." };
    const layout = layoutSlide(measure, slide, { index: 1, total: 5, style, fonts, icon: "clock", accent: "#ff0000" });
    expect(layout.bar).toBeNull();
    expect(layout.icon).toMatchObject({ id: "clock", x: 96 + 84, radius: 84, color: "#ff0000", ink: style.heading });
    const firstLine = layout.text[0]!;
    const size = Number(/(\d+)px/.exec(firstLine.font)![1]);
    // The whole badge is on the slide and clear of the first line of words.
    expect(layout.icon!.y - layout.icon!.radius).toBeGreaterThanOrEqual(96);
    expect(layout.icon!.y + layout.icon!.radius).toBeLessThan(firstLine.y - size);
  });

  it("gives the cover a larger badge", () => {
    const radius = (index: number) => layoutSlide(measure, { heading: "Hi", body: "" }, { index, total: 3, style, fonts, icon: "spark" }).icon!.radius;
    expect(radius(0)).toBe(96);
    expect(radius(1)).toBe(84);
  });

  it("keeps the shapes level with the badge, to its right and on the slide", () => {
    const layout = layoutSlide(measure, { heading: "Hi", body: "Some words." }, { index: 2, total: 4, style, fonts, icon: "bulb" });
    const icon = layout.icon!;
    expect(layout.shapes).toHaveLength(4);
    for (const shape of layout.shapes) {
      expect(shape.x - shape.size).toBeGreaterThan(icon.x + icon.radius);
      expect(shape.x + shape.size).toBeLessThan(SLIDE_WIDTH);
      // Even turned corner-up, a shape stays within the height of the badge.
      expect(Math.abs(shape.y - icon.y) + shape.size * 0.71).toBeLessThanOrEqual(icon.radius);
    }
  });

  it("varies the shapes from slide to slide", () => {
    const kinds = (index: number) => layoutSlide(measure, { heading: "Hi", body: "" }, { index, total: 4, style, fonts, icon: "bulb" }).shapes.map((s) => s.kind);
    expect(kinds(1)).not.toEqual(kinds(2));
  });

  it("still says when the words are too many, with the badge taking room", () => {
    const opts = { index: 1, total: 2, style, fonts, icon: "check" };
    const lines = Array.from({ length: 60 }, (_, i) => `Line ${i}`).join("\n");
    expect(layoutSlide(measure, { heading: "Checklist", body: lines }, opts).fits).toBe(false);
    expect(layoutSlide(measure, { heading: "Checklist", body: "Three short tips." }, opts).fits).toBe(true);
  });
});
