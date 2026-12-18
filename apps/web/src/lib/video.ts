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
  const words = `${scene.heading} ${scene.body}`.split(/\s+/).filter(Boolean).length;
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

export interface SceneLayout {
  background: SlideStyle["background"];
  accent: string;
  /** The accent bar above the text. It comes in with the first line. */
  bar: { x: number; y: number; width: number; height: number };
  /** Every line of text with the order it comes in. */
  lines: (TextOp & { order: number })[];
  /** The name or handle at the foot of every scene. It does not move. */
  footer: TextOp | null;
  /** False when the words are too many for one screen even at the smallest text size. */
  fits: boolean;
}

// The apps draw their own buttons and captions over a full-screen video, so
// the words keep clear of the top, the bottom and the right-hand edge.
const SAFE = { top: 260, bottom: 440, left: 96, right: 168 };
const SCALES = [1, 0.9, 0.8, 0.7, 0.62, 0.54];

/**
 * Where every piece of a scene goes. Text starts large and steps down in size
 * until the heading and body fit in the part of the screen the apps leave clear.
 */
export function layoutScene(
  measure: Measure,
  scene: Slide,
  opts: { index: number; style: SlideStyle; accent?: string; footer?: string; fonts: SlideFonts },
): SceneLayout {
  const { style, fonts } = opts;
  const width = VIDEO_WIDTH - SAFE.left - SAFE.right;
  const available = VIDEO_HEIGHT - SAFE.top - SAFE.bottom - 64;
  // The first scene is the hook: its heading is set larger.
  const base = opts.index === 0 ? { heading: 112, body: 56 } : { heading: 92, body: 54 };

  let fit = { headingSize: 0, bodySize: 0, headingLines: [] as string[], bodyLines: [] as string[], gap: 0, height: 0 };
  for (const scale of SCALES) {
    const headingSize = Math.round(base.heading * scale);
    const bodySize = Math.max(40, Math.round(base.body * Math.max(scale, 0.75)));
    const headingLines = scene.heading ? wrapText(measure, scene.heading, `700 ${headingSize}px ${fonts.display}`, width) : [];
    const bodyLines = scene.body ? wrapText(measure, scene.body, `400 ${bodySize}px ${fonts.sans}`, width) : [];
    const gap = headingLines.length && bodyLines.length ? Math.round(headingSize * 0.55) : 0;
    const height = headingLines.length * headingSize * 1.16 + gap + bodyLines.length * bodySize * 1.4;
    fit = { headingSize, bodySize, headingLines, bodyLines, gap, height };
    if (height <= available) break;
  }

  const lines: SceneLayout["lines"] = [];
  const top = SAFE.top + 64 + Math.max(0, (available - fit.height) / 2);
  let y = top;
  let order = 1; // The bar is 0.
  for (const text of fit.headingLines) {
    y += fit.headingSize * 1.16;
    lines.push({ text, x: SAFE.left, y: Math.round(y - fit.headingSize * 0.2), font: `700 ${fit.headingSize}px ${fonts.display}`, color: style.heading, align: "left", order: order++ });
  }
  y += fit.gap;
  order += 1; // A beat between the heading and the body.
  for (const text of fit.bodyLines) {
    y += fit.bodySize * 1.4;
    lines.push({ text, x: SAFE.left, y: Math.round(y - fit.bodySize * 0.35), font: `400 ${fit.bodySize}px ${fonts.sans}`, color: style.body, align: "left", order: order++ });
  }

  const footer = opts.footer?.trim();
  return {
    background: style.background,
    accent: (opts.accent && hexColor(opts.accent)) || style.accent,
    bar: { x: SAFE.left, y: Math.round(top - 44), width: 140, height: 14 },
    lines,
    footer: footer
      ? { text: clip(footer, 40), x: SAFE.left, y: VIDEO_HEIGHT - SAFE.bottom + 96, font: `600 36px ${fonts.sans}`, color: style.muted, align: "left" }
      : null,
    fits: fit.height <= available,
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
