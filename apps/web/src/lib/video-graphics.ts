/**
 * The pictures an idea video draws around its words: one line icon per scene,
 * chosen from the scene's own words, and numbers that count up. Plain data and
 * arithmetic, so it runs the same in the browser and in tests.
 */
import type { Slide } from "./carousel";

export interface SceneIcon {
  id: string;
  /** Line drawings on a 24 by 24 grid, as SVG path data. Drawn as strokes, never filled. */
  paths: readonly string[];
  /** Word starts that call for this icon: "career" also matches "careers". */
  words: readonly string[];
}

const RING = "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18";

/** In order of preference when two icons match at the same place in the text. */
export const SCENE_ICONS: readonly SceneIcon[] = [
  { id: "document", paths: ["M7 3h7l4 4v14H7z", "M14 3v4h4", "M10 12h5", "M10 16h5"], words: ["resume", "résumé", "cv", "letter", "document", "template", "page", "writ", "draft", "list"] },
  { id: "briefcase", paths: ["M4 8h16v11H4z", "M9 8V5h6v3", "M4 13h16"], words: ["career", "job", "work", "hire", "hiring", "employer", "recruit", "role", "business", "client", "experience"] },
  { id: "money", paths: [RING, "M15 9.5c-.6-1-1.7-1.5-3-1.5c-1.7 0-3 .8-3 2s1.2 1.8 3 2s3 .8 3 2s-1.3 2-3 2c-1.3 0-2.4-.5-3-1.5", "M12 6v2", "M12 16v2"], words: ["price", "pricing", "pay", "paid", "salary", "money", "cost", "earn", "revenue", "budget", "income", "profit", "sale"] },
  { id: "chart", paths: ["M4 4v16h16", "M8 16v-4", "M12 16V8", "M16 16v-6"], words: ["grow", "growth", "increase", "result", "number", "data", "metric", "analytic", "track", "measure", "reach", "views"] },
  { id: "clock", paths: [RING, "M12 7v5l3 2"], words: ["time", "hour", "minute", "second", "fast", "quick", "deadline", "daily", "week", "month", "schedule", "today", "late", "early"] },
  { id: "warning", paths: ["M12 4L3 19h18z", "M12 10v4", "M12 16.5v.5"], words: ["mistake", "avoid", "stop", "wrong", "never", "don't", "dont", "risk", "fail", "problem", "stuck", "myth"] },
  { id: "target", paths: [RING, "M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10", "M12 11.5v1"], words: ["goal", "focus", "aim", "target", "niche", "specific", "plan", "strategy"] },
  { id: "people", paths: ["M9 11a3 3 0 1 0 0-6a3 3 0 0 0 0 6", "M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5", "M16 11a2.5 2.5 0 1 0 0-5", "M17 14c2 .4 3.5 2 3.5 4.5"], words: ["team", "people", "audience", "community", "network", "follow", "customer", "manager", "friend", "everyone", "viewer"] },
  { id: "chat", paths: ["M4 5h16v11H10l-5 4v-4H4z"], words: ["say", "talk", "ask", "question", "comment", "message", "interview", "answer", "tell", "story", "feedback", "reply"] },
  { id: "search", paths: ["M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13", "M15.5 15.5L20 20"], words: ["find", "search", "look", "research", "discover", "spot", "notice", "check"] },
  { id: "steps", paths: ["M4 19h5v-5h5v-5h6"], words: ["step", "path", "switch", "change", "move", "journey", "level", "next", "transition", "pivot", "skill"] },
  { id: "link", paths: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"], words: ["link", "click", "visit", "site", "website", "bio", "download", "sign up", "join", "try"] },
  { id: "phone", paths: ["M8 3h8v18H8z", "M11 18h2"], words: ["video", "post", "phone", "app", "scroll", "tiktok", "youtube", "content", "online", "social"] },
  { id: "bulb", paths: ["M9 17h6", "M10 20h4", "M8.5 14a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2v1h-5v-1c0-.8-.4-1.5-1-2z"], words: ["idea", "tip", "think", "learn", "know", "secret", "trick", "insight", "lesson", "remember"] },
  { id: "heart", paths: ["M12 20s-7-4.4-7-9.5A4 4 0 0 1 12 8a4 4 0 0 1 7 2.5C19 15.6 12 20 12 20z"], words: ["love", "care", "favorite", "feel", "enjoy", "passion", "trust", "confiden"] },
  { id: "star", paths: ["M12 3.5l2.6 5.4l5.9.8l-4.3 4.1l1 5.9L12 16.9l-5.2 2.8l1-5.9l-4.3-4.1l5.9-.8z"], words: ["best", "top", "win", "success", "great", "stand out", "strong", "proof", "achieve"] },
  { id: "bolt", paths: ["M13 3L5 13h6l-1 8l8-10h-6z"], words: ["start", "launch", "boost", "power", "energy", "now", "action", "instant", "ready"] },
  { id: "check", paths: ["M5 12.5l4.5 4.5L19 7.5"], words: ["done", "yes", "right", "simple", "easy", "works", "fix", "solve"] },
  { id: "spark", paths: ["M12 3v4", "M12 17v4", "M3 12h4", "M17 12h4", "M5.6 5.6l2.8 2.8", "M15.6 15.6l2.8 2.8", "M18.4 5.6l-2.8 2.8", "M8.4 15.6l-2.8 2.8"], words: ["new", "surprise", "magic", "wow"] },
  { id: "arrow", paths: ["M5 12h14", "M13 6l6 6l-6 6"], words: ["go", "get", "grab", "here", "more"] },
];

export function sceneIcon(id: string): SceneIcon {
  return SCENE_ICONS.find((icon) => icon.id === id) ?? SCENE_ICONS.find((icon) => icon.id === "spark")!;
}

/** The icons that match a scene's words, the one whose word comes first in the text first. */
function matches(scene: Slide): string[] {
  const text = ` ${`${scene.heading} ${scene.body}`.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ")}`;
  return SCENE_ICONS.map((icon) => {
    const places = icon.words.map((word) => text.indexOf(` ${word}`)).filter((at) => at >= 0);
    return { id: icon.id, at: places.length ? Math.min(...places) : -1 };
  })
    .filter((m) => m.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((m) => m.id);
}

/** Used when a scene's words call for nothing in particular, in turn. */
const GENERAL = ["check", "bulb", "star", "bolt", "steps", "target"];

/**
 * One icon id per scene. A scene gets the icon its own words call for. Failing
 * that the hook gets a spark, the closing ask an arrow and the rest a general
 * one. No two scenes in a row share an icon.
 */
export function sceneIcons(scenes: readonly Slide[]): string[] {
  const picked: string[] = [];
  scenes.forEach((scene, index) => {
    const before = picked[index - 1];
    const fallback = index === 0 ? ["spark"] : index === scenes.length - 1 ? ["arrow"] : [];
    const choices = [...matches(scene), ...fallback, ...GENERAL.slice(index % GENERAL.length), ...GENERAL];
    picked.push(choices.find((id) => id !== before) ?? "spark");
  });
  return picked;
}

/**
 * A number on its way up: "5" shows 0, 1, 2 and so on as progress goes from 0
 * to 1, keeping anything around it such as "$" or "%". Only whole numbers up
 * to 999 count. Everything else, a year included, is shown as written.
 */
export function countText(word: string, progress: number): string {
  const match = /^(\D*)(\d{1,3})(\D*)$/.exec(word);
  if (!match) return word;
  const p = Math.min(1, Math.max(0, progress));
  return `${match[1]}${Math.round(Number(match[2]) * p)}${match[3]}`;
}

/** Grows past full size and settles back: 0 at the start, 1 at the end, about 1.1 on the way. */
export function pop(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  const back = 1.70158;
  return 1 + (back + 1) * (p - 1) ** 3 + back * (p - 1) ** 2;
}

/**
 * How much of the screen the color sweep between two scenes covers, as the
 * left and right edge from 0 to 1. It closes over the last moments of a scene
 * and opens over the first moments of the next. Null when nothing is covered.
 */
export function sweep(index: number, into: number, left: number, last: boolean): { from: number; to: number } | null {
  const CLOSE = 0.22;
  const OPEN = 0.32;
  if (!last && left < CLOSE) return { from: 0, to: 1 - left / CLOSE };
  if (index > 0 && into < OPEN) return { from: into / OPEN, to: 1 };
  return null;
}
