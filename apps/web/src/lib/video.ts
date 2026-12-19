/**
 * Idea to video: a short animated text video made from the same slides a
 * carousel uses. Everything here is arithmetic on text and time, so it runs
 * the same in the browser (which draws each frame on a canvas) and in tests.
 */
import { hexColor, wrapText, type Measure, type Slide, type SlideFonts, type SlideStyle, type TextOp } from "./carousel";

/** Portrait 9:16, the size TikTok and YouTube Shorts show full screen. */
export const VIDEO_WIDTH = 1080;
export const VIDEO_HEIGHT = 1920;
export const VIDEO_FPS = 30;

/** A video is read one scene at a time, so it gets fewer and shorter scenes than a carousel has slides. */
export const MAX_SCENES = 8;
export const SCENE_HEADING_MAX = 70;
export const SCENE_BODY_MAX = 160;

const MIN_SCENE_SECONDS = 2.5;
const MAX_SCENE_SECONDS = 7;
/** TikTok takes videos from 3 seconds; YouTube Shorts run up to 3 minutes. Eight scenes of 7 seconds stay well inside both. */
export const MIN_VIDEO_SECONDS = 3;

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Trims scenes, drops empty ones and keeps them within what one screen of video can hold. */
export function tidyScenes(scenes: readonly Slide[]): Slide[] {
  return scenes
    .map((s) => ({
      heading: clip(s.heading.replace(/\s+/g, " ").trim(), SCENE_HEADING_MAX),
      body: clip(s.body.replace(/\s+/g, " ").trim(), SCENE_BODY_MAX),
    }))
    .filter((s) => s.heading || s.body)
    .slice(0, MAX_SCENES);
}

/** How long a scene stays up: time to notice it plus time to read it, at an unhurried 2.8 words a second. */
export function sceneSeconds(scene: Slide): number {
  const words = plainText(`${scene.heading} ${scene.body}`).split(" ").filter(Boolean).length;
  const seconds = 1.2 + words / 2.8;
  return Math.round(Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, seconds)) * 10) / 10;
}

export interface SceneTime {
  /** Seconds from the start of the video. */
  start: number;
  end: number;
}

/** When each scene starts and ends, back to back. */
export function sceneTimes(scenes: readonly Slide[]): SceneTime[] {
  let at = 0;
  return scenes.map((scene) => {
    const start = at;
    at = Math.round((at + sceneSeconds(scene)) * 10) / 10;
    return { start, end: at };
  });
}

export function videoSeconds(times: readonly SceneTime[]): number {
  return Math.max(times.at(-1)?.end ?? 0, times.length ? MIN_VIDEO_SECONDS : 0);
}

export function frameCount(seconds: number): number {
  return Math.ceil(seconds * VIDEO_FPS);
}

/** Which scene is on screen at a moment, and how far into it. Past the end, the last scene stays up. */
export function sceneAt(times: readonly SceneTime[], seconds: number): { index: number; into: number; left: number } | null {
  if (!times.length) return null;
  const found = times.findIndex((t) => seconds < t.end);
  const index = found === -1 ? times.length - 1 : found;
  const time = times[index]!;
  return { index, into: Math.max(0, seconds - time.start), left: Math.max(0, time.end - seconds) };
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Starts fast and settles: the standard "ease out cubic". */
export const easeOut = (n: number) => 1 - (1 - clamp01(n)) ** 3;

const LINE_STAGGER = 0.09;
const LINE_IN = 0.45;
const SCENE_OUT = 0.3;

/**
 * How one line of a scene looks at a moment: lines rise and fade in one after
 * another, and the whole scene fades out just before the next. The last scene
 * holds to the end so the video closes on its call to action.
 */
export function lineMotion(order: number, into: number, left: number, last: boolean): { alpha: number; rise: number } {
  const shown = easeOut((into - order * LINE_STAGGER) / LINE_IN);
  const leaving = last ? 1 : clamp01(left / SCENE_OUT);
  return { alpha: shown * leaving, rise: Math.round((1 - shown) * 48) };
}

/**
 * A video design: a carousel design's colors plus what moves behind the words.
 * The first three share their ids and colors with the carousel designs.
 */
export interface VideoStyle extends SlideStyle {
  /** What drifts behind the words, so the picture is never still. */
  backdrop: "glow" | "grid" | "beams" | "rings";
  /** A second color for the backdrop, beside the accent. */
  second: string;
}

export const VIDEO_STYLES: readonly VideoStyle[] = [
  { id: "midnight", label: "Midnight", background: ["#0b0d12", "#111827"], heading: "#f4f6f9", body: "#c2c8d4", muted: "#9aa1b2", accent: "#00a8ff", backdrop: "glow", second: "#7c3aed" },
  { id: "paper", label: "Paper", background: ["#f7f5f0"], heading: "#14161c", body: "#3a3f4b", muted: "#6b7280", accent: "#5b3dff", backdrop: "grid", second: "#f59e0b" },
  { id: "spectrum", label: "Spectrum", background: ["#5b3dff", "#c026d3"], heading: "#ffffff", body: "#f1ecff", muted: "#ddd3ff", accent: "#ffd600", backdrop: "rings", second: "#22d3ee" },
  { id: "sunset", label: "Sunset", background: ["#ff5f6d", "#7a1fa2"], heading: "#ffffff", body: "#ffe9ec", muted: "#ffd0d6", accent: "#ffe066", backdrop: "beams", second: "#ffb347" },
  { id: "forest", label: "Forest", background: ["#052e2b", "#0b1f14"], heading: "#f1fff7", body: "#bfe3d0", muted: "#8fb8a3", accent: "#34d399", backdrop: "glow", second: "#fde047" },
  { id: "bold", label: "Bold", background: ["#000000"], heading: "#ffffff", body: "#d4d4d8", muted: "#a1a1aa", accent: "#facc15", backdrop: "beams", second: "#ef4444" },
];

export function videoStyle(id: string): VideoStyle {
  return VIDEO_STYLES.find((s) => s.id === id) ?? VIDEO_STYLES[0]!;
}

/** One word of a heading, and whether it is shown in the accent color. */
export interface HeadingWord {
  text: string;
  strong: boolean;
}

/**
 * Splits a heading into words. Words between *stars* are the ones to show in
 * the accent color. When none are starred, the numbers are, and failing those
 * the last word: every heading gets one spot of color.
 */
export function headingWords(heading: string): HeadingWord[] {
  const words: HeadingWord[] = [];
  let at = 0;
  const add = (text: string, strong: boolean) => {
    for (const word of text.replace(/\*/g, "").split(/\s+/).filter(Boolean)) words.push({ text: word, strong });
  };
  for (const match of heading.matchAll(/\*([^*]+)\*/g)) {
    add(heading.slice(at, match.index), false);
    add(match[1]!, true);
    at = match.index + match[0].length;
  }
  add(heading.slice(at), false);
  if (words.length > 1 && !words.some((w) => w.strong)) {
    const numbers = words.filter((w) => /\d/.test(w.text));
    for (const word of numbers.length && numbers.length < words.length ? numbers : [words.at(-1)!]) word.strong = true;
  }
  return words;
}

/** A scene's words without the stars that mark the accent words. */
export function plainText(text: string): string {
  return text.replace(/\*/g, "").replace(/\s+/g, " ").trim();
}

/** A piece of a scene's text. A heading word shown in the accent color also says how wide and tall it is, for the highlight drawn behind it. */
export type SceneLine = TextOp & { order: number; strong?: { width: number; size: number } };

export interface SceneLayout {
  background: SlideStyle["background"];
  backdrop: VideoStyle["backdrop"];
  accent: string;
  second: string;
  /** The color of the main text, also used for the parts of the progress bar not yet reached. */
  ink: string;
  /** The scene's number above the text, on the scenes between the hook and the closing ask. */
  kicker: SceneLine | null;
  /** The accent bar above the text. It grows from its middle with the first word. Null when an icon takes its place. */
  bar: { x: number; y: number; width: number; height: number } | null;
  /** The scene's picture above the text, by its middle. Null when graphics are off. */
  icon: { id: string; x: number; y: number; radius: number } | null;
  /** Every piece of text with the order it comes in: heading words one by one, then body lines. */
  lines: SceneLine[];
  /** The name or handle at the foot of every scene. It does not move. */
  footer: TextOp | null;
  /** False when the words are too many for one screen even at the smallest text size. */
  fits: boolean;
}

// The apps draw their own header, buttons and captions over a full-screen
// video. The words sit in the middle of what is left, with the same margin on
// both sides so they look centered whether or not the buttons are showing.
export const SAFE = { top: 260, bottom: 400, side: 140 };
const SCALES = [1, 0.9, 0.8, 0.7, 0.62, 0.54];
const CENTER = VIDEO_WIDTH / 2;
/** The round badge a scene's icon sits in. */
const ICON_RADIUS = 108;
/** Each heading word arrives this many line-steps after the one before. */
const WORD_STEP = 0.6;

/** Breaks words into lines no wider than the space, measuring each line as it would be drawn. */
function wrapWords(measure: Measure, words: readonly HeadingWord[], font: string, maxWidth: number): HeadingWord[][] {
  const lines: HeadingWord[][] = [];
  let line: HeadingWord[] = [];
  for (const word of words) {
    const next = [...line, word];
    if (line.length && measure(next.map((w) => w.text).join(" "), font) > maxWidth) {
      lines.push(line);
      line = [word];
    } else line = next;
  }
  if (line.length) lines.push(line);
  return lines;
}

/**
 * Where every piece of a scene goes. Text starts large and steps down in size
 * until the heading and body fit in the part of the screen the apps leave
 * clear. Everything is centered on the screen.
 */
export function layoutScene(
  measure: Measure,
  scene: Slide,
  opts: { index: number; total?: number; style: SlideStyle | VideoStyle; accent?: string; footer?: string; fonts: SlideFonts; icon?: string },
): SceneLayout {
  const { style, fonts } = opts;
  const accent = (opts.accent && hexColor(opts.accent)) || style.accent;
  const width = VIDEO_WIDTH - SAFE.side * 2;
  // Numbered: the scenes between the hook and the closing ask.
  const numbered = opts.index > 0 && opts.total !== undefined && opts.index < opts.total - 1;
  // The number, then the icon or the bar, and the gap under it.
  const mark = opts.icon ? ICON_RADIUS * 2 + 48 : 64;
  const above = (numbered ? (opts.icon ? 104 : 84) : 0) + mark;
  const footer = opts.footer?.trim() ? clip(opts.footer.trim(), 40) : "";
  // The name sits on the last clear line above the apps' own caption, so it is never covered.
  const below = footer ? 88 : 0;
  const available = VIDEO_HEIGHT - SAFE.top - SAFE.bottom - above - below;
  // The first scene is the hook: its heading is set larger.
  const base = opts.index === 0 ? { heading: 116, body: 56 } : { heading: 96, body: 54 };
  const words = headingWords(scene.heading);
  const body = plainText(scene.body);

  let fit = { headingSize: 0, bodySize: 0, headingLines: [] as HeadingWord[][], bodyLines: [] as string[], gap: 0, height: 0, widest: 0 };
  for (const scale of SCALES) {
    const headingSize = Math.round(base.heading * scale);
    const bodySize = Math.max(40, Math.round(base.body * Math.max(scale, 0.75)));
    const headingLines = wrapWords(measure, words, `700 ${headingSize}px ${fonts.display}`, width);
    const bodyLines = body ? wrapText(measure, body, `400 ${bodySize}px ${fonts.sans}`, width) : [];
    const gap = headingLines.length && bodyLines.length ? Math.round(headingSize * 0.55) : 0;
    const height = headingLines.length * headingSize * 1.16 + gap + bodyLines.length * bodySize * 1.4;
    // A single word wider than the screen has to shrink too.
    const widest = Math.max(
      0,
      ...headingLines.map((line) => measure(line.map((w) => w.text).join(" "), `700 ${headingSize}px ${fonts.display}`)),
      ...bodyLines.map((line) => measure(line, `400 ${bodySize}px ${fonts.sans}`)),
    );
    fit = { headingSize, bodySize, headingLines, bodyLines, gap, height, widest };
    if (height <= available && widest <= width) break;
  }

  const lines: SceneLayout["lines"] = [];
  const top = SAFE.top + above + Math.max(0, (available - fit.height) / 2);
  const headingFont = `700 ${fit.headingSize}px ${fonts.display}`;
  const bodyFont = `400 ${fit.bodySize}px ${fonts.sans}`;
  let y = top;
  let order = 1; // The bar and the number are 0.
  for (const line of fit.headingLines) {
    y += fit.headingSize * 1.16;
    const baseline = Math.round(y - fit.headingSize * 0.2);
    const text = line.map((w) => w.text).join(" ");
    let x = CENTER - measure(text, headingFont) / 2;
    line.forEach((word, i) => {
      lines.push({
        text: word.text,
        x: Math.round(x),
        y: baseline,
        font: headingFont,
        color: word.strong ? accent : style.heading,
        align: "left",
        order,
        ...(word.strong && opts.icon ? { strong: { width: Math.round(measure(word.text, headingFont)), size: fit.headingSize } } : {}),
      });
      // The next word starts where this one and its space end, measured together so letter fitting between them is kept.
      x = CENTER - measure(text, headingFont) / 2 + measure(`${line.slice(0, i + 1).map((w) => w.text).join(" ")} `, headingFont);
      order = Math.round((order + WORD_STEP) * 10) / 10;
    });
  }
  y += fit.gap;
  order = Math.ceil(order) + 1; // A beat between the heading and the body.
  for (const text of fit.bodyLines) {
    y += fit.bodySize * 1.4;
    lines.push({ text, x: Math.round(CENTER - measure(text, bodyFont) / 2), y: Math.round(y - fit.bodySize * 0.35), font: bodyFont, color: style.body, align: "left", order: order++ });
  }

  const footerFont = `600 36px ${fonts.sans}`;
  const kickerText = String(opts.index).padStart(2, "0");
  const kickerFont = `700 52px ${fonts.display}`;
  const video = "backdrop" in style ? style : null;
  return {
    background: style.background,
    backdrop: video?.backdrop ?? "glow",
    accent,
    second: video?.second ?? accent,
    ink: style.heading,
    kicker: numbered
      ? { text: kickerText, x: Math.round(CENTER - measure(kickerText, kickerFont) / 2), y: Math.round(top - mark - (opts.icon ? 40 : 20)), font: kickerFont, color: accent, align: "left", order: 0 }
      : null,
    bar: opts.icon ? null : { x: CENTER - 70, y: Math.round(top - 44), width: 140, height: 12 },
    icon: opts.icon ? { id: opts.icon, x: CENTER, y: Math.round(top - 48 - ICON_RADIUS), radius: ICON_RADIUS } : null,
    lines,
    footer: footer
      ? { text: footer, x: Math.round(CENTER - measure(footer, footerFont) / 2), y: VIDEO_HEIGHT - SAFE.bottom - 12, font: footerFont, color: style.muted, align: "left" }
      : null,
    // A word still wider than the screen at the smallest size would be cut off at the edges.
    fits: fit.height <= available && fit.widest <= width,
  };
}

/** Which kind of post suits a network: a video where videos are the norm, swipeable slides elsewhere. */
export type PostFormat = "video" | "carousel";
export const FORMAT_NETWORKS = {
  video: ["tiktok", "youtube"],
  carousel: ["linkedin", "instagram", "facebook"],
} as const satisfies Record<PostFormat, readonly string[]>;

export function formatFor(network: string): PostFormat {
  return (FORMAT_NETWORKS.video as readonly string[]).includes(network) ? "video" : "carousel";
}
