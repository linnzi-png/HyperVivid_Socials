/**
 * Script to carousel: turning text into slide images. Everything here is
 * plain arithmetic on text, so it runs the same in the browser (which draws
 * the result on a canvas) and in tests.
 */

export interface Slide {
  heading: string;
  body: string;
}

/** The most slides one carousel can have. Instagram and Facebook take 10, the lowest of the networks. */
export const MAX_SLIDES = 10;
export const HEADING_MAX = 90;
export const BODY_MAX = 320;

/** Portrait 4:5, the size Instagram, LinkedIn, Facebook and TikTok all show in full. */
export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;

export interface SlideStyle {
  id: string;
  label: string;
  /** One color, or two for a top-left to bottom-right gradient. */
  background: readonly [string] | readonly [string, string];
  heading: string;
  body: string;
  muted: string;
  /** The default accent. The creator can replace it with their own brand color. */
  accent: string;
}

export const SLIDE_STYLES: readonly SlideStyle[] = [
  { id: "midnight", label: "Midnight", background: ["#0b0d12"], heading: "#f4f6f9", body: "#c2c8d4", muted: "#9aa1b2", accent: "#00a8ff" },
  { id: "paper", label: "Paper", background: ["#f7f5f0"], heading: "#14161c", body: "#3a3f4b", muted: "#6b7280", accent: "#5b3dff" },
  { id: "spectrum", label: "Spectrum", background: ["#5b3dff", "#c026d3"], heading: "#ffffff", body: "#f1ecff", muted: "#ddd3ff", accent: "#ffd600" },
] as const;

export function slideStyle(id: string): SlideStyle {
  return SLIDE_STYLES.find((s) => s.id === id) ?? SLIDE_STYLES[0]!;
}

/** A six-digit hex color such as #5b3dff, or null when the text isn't one. */
export function hexColor(value: string): string | null {
  const v = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : null;
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Trims slides, drops empty ones and keeps them within the limits the slide designs can fit. */
export function tidySlides(slides: readonly Slide[]): Slide[] {
  return slides
    .map((s) => ({
      heading: clip(s.heading.replace(/\s+/g, " ").trim(), HEADING_MAX),
      body: clip(s.body.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim(), BODY_MAX),
    }))
    .filter((s) => s.heading || s.body)
    .slice(0, MAX_SLIDES);
}

const SENTENCE = /[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g;

function sentences(text: string): string[] {
  return (text.match(SENTENCE) ?? []).map((s) => s.trim()).filter(Boolean);
}

/**
 * Splits a script into slides without AI: one slide per paragraph, or per
 * sentence when the script is a single paragraph. A paragraph's first
 * sentence becomes the heading when it is short enough to be one.
 */
export function splitScript(script: string): Slide[] {
  const paragraphs = script
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const chunks = paragraphs.length > 1 ? paragraphs : sentences(paragraphs[0] ?? "");
  return tidySlides(
    chunks.map((chunk) => {
      const [first, ...rest] = sentences(chunk);
      if (!first) return { heading: "", body: "" };
      if ([...first].length <= HEADING_MAX) return { heading: first, body: rest.join(" ") };
      return { heading: "", body: chunk };
    }),
  );
}

/** How wide a piece of text is in a given CSS font. The browser's canvas answers this; tests pass their own. */
export type Measure = (text: string, font: string) => number;

/** Breaks text into lines no wider than maxWidth. A single word wider than the line is broken by character. */
export function wrapText(measure: Measure, text: string, font: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate, font) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      let piece = "";
      for (const char of word) {
        if (piece && measure(piece + char, font) > maxWidth) {
          lines.push(piece);
          piece = char;
        } else piece += char;
      }
      line = piece;
    }
    if (line) lines.push(line);
  }
  return lines;
}

export interface TextOp {
  text: string;
  x: number;
  /** The text's baseline. */
  y: number;
  font: string;
  color: string;
  align: "left" | "right";
}

/** A small outlined shape drawn faintly behind a slide's words. */
export interface SlideShape {
  kind: "circle" | "plus" | "square" | "triangle";
  /** The shape's center. */
  x: number;
  y: number;
  size: number;
  /** How far it is turned, in radians. */
  turn: number;
  color: string;
}

export interface SlideLayout {
  background: SlideStyle["background"];
  /** The accent bar above the text. Null when an icon takes its place. */
  bar: { x: number; y: number; width: number; height: number; color: string } | null;
  /** The icon badge above the text, by its center. Null on a slide without graphics. */
  icon: { id: string; x: number; y: number; radius: number; color: string; ink: string } | null;
  /** A soft circle of the accent color in the top right corner, behind everything else. */
  glow: { x: number; y: number; radius: number; color: string } | null;
  shapes: SlideShape[];
  text: TextOp[];
  /** False when the words are too many for the slide even at the smallest text size. */
  fits: boolean;
}

export interface SlideFonts {
  /** CSS font-family for headings, for example the app's display font. */
  display: string;
  /** CSS font-family for body text. */
  sans: string;
}

const PAD = 96;
const FOOTER = 110;
const SCALES = [1, 0.9, 0.8, 0.7, 0.62, 0.54, 0.46];
/** The room between the icon badge and the first line of text. */
const ICON_GAP = 44;
const SHAPE_KINDS = ["circle", "plus", "square", "triangle"] as const;

/**
 * The shapes scattered to the right of a slide's icon badge, level with it, where
 * no words go. Each slide turns and orders them differently so a carousel doesn't
 * repeat itself.
 */
function slideShapes(index: number, row: number, colors: readonly string[]): SlideShape[] {
  return [430, 600, 770, 925].map((x, i) => ({
    kind: SHAPE_KINDS[(i + index) % SHAPE_KINDS.length]!,
    x,
    y: Math.round(row + ((i + index) % 2 ? 34 : -34)),
    size: 30 + ((i * 17 + index * 7) % 23),
    turn: ((i * 37 + index * 23) % 90) * (Math.PI / 180),
    color: colors[(i + index) % colors.length]!,
  }));
}

/**
 * Where every piece of a slide goes. Text starts large and steps down in size
 * until the heading and body fit between the top padding and the footer.
 */
export function layoutSlide(
  measure: Measure,
  slide: Slide,
  opts: {
    index: number;
    total: number;
    style: SlideStyle;
    accent?: string;
    footer?: string;
    fonts: SlideFonts;
    /** The id of the icon to draw above the text. With one, the slide also gets its shapes and glow. */
    icon?: string;
  },
): SlideLayout {
  const { style, fonts } = opts;
  const accent = (opts.accent && hexColor(opts.accent)) || style.accent;
  const width = SLIDE_WIDTH - PAD * 2;
  // The cover's badge is a little larger, like its heading.
  const radius = opts.icon ? (opts.index === 0 ? 96 : 84) : 0;
  // What sits above the text: the icon badge, or the accent bar.
  const mark = opts.icon ? radius * 2 + ICON_GAP : 48;
  const available = SLIDE_HEIGHT - PAD * 2 - FOOTER - mark;
  // The first slide is the cover: its heading is set larger.
  const base = opts.index === 0 ? { heading: 96, body: 46 } : { heading: 72, body: 44 };

  let fit = { headingSize: 0, bodySize: 0, headingLines: [] as string[], bodyLines: [] as string[], gap: 0, height: 0 };
  for (const scale of SCALES) {
    const headingSize = Math.round(base.heading * scale);
    const bodySize = Math.max(28, Math.round(base.body * Math.max(scale, 0.7)));
    const headingLines = slide.heading ? wrapText(measure, slide.heading, `700 ${headingSize}px ${fonts.display}`, width) : [];
    const bodyLines = slide.body ? wrapText(measure, slide.body, `400 ${bodySize}px ${fonts.sans}`, width) : [];
    const gap = headingLines.length && bodyLines.length ? Math.round(headingSize * 0.6) : 0;
    const height = headingLines.length * headingSize * 1.16 + gap + bodyLines.length * bodySize * 1.42;
    fit = { headingSize, bodySize, headingLines, bodyLines, gap, height };
    if (height <= available) break;
  }

  const text: TextOp[] = [];
  const top = PAD + mark + Math.max(0, (available - fit.height) / 2);
  let y = top;
  for (const line of fit.headingLines) {
    y += fit.headingSize * 1.16;
    text.push({ text: line, x: PAD, y: Math.round(y - fit.headingSize * 0.2), font: `700 ${fit.headingSize}px ${fonts.display}`, color: style.heading, align: "left" });
  }
  y += fit.gap;
  for (const line of fit.bodyLines) {
    y += fit.bodySize * 1.42;
    text.push({ text: line, x: PAD, y: Math.round(y - fit.bodySize * 0.35), font: `400 ${fit.bodySize}px ${fonts.sans}`, color: style.body, align: "left" });
  }

  const footerFont = `600 30px ${fonts.sans}`;
  const footerY = SLIDE_HEIGHT - PAD;
  const footer = opts.footer?.trim();
  if (footer) text.push({ text: clip(footer, 40), x: PAD, y: footerY, font: footerFont, color: style.muted, align: "left" });
  text.push({ text: `${opts.index + 1} / ${opts.total}`, x: SLIDE_WIDTH - PAD, y: footerY, font: footerFont, color: style.muted, align: "right" });

  const row = Math.round(top - ICON_GAP - radius);
  return {
    background: style.background,
    bar: opts.icon ? null : { x: PAD, y: Math.round(top - 40), width: 120, height: 12, color: accent },
    icon: opts.icon ? { id: opts.icon, x: PAD + radius, y: row, radius, color: accent, ink: style.heading } : null,
    glow: opts.icon ? { x: SLIDE_WIDTH - 30, y: 40, radius: 250, color: accent } : null,
    shapes: opts.icon ? slideShapes(opts.index, row, [accent, style.heading, style.muted]) : [],
    text,
    fits: fit.height <= available,
  };
}
