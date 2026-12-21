import { BlockList, isIP } from "node:net";
import type { SocialNetwork } from "@hypervivid/core";
import { CAPABILITIES } from "@hypervivid/publishers";
import { isHttpsLink, LINK_WORKS, SHIPPED_MAX, SHIPPED_TITLE_MAX } from "./ai/shipped";

/** Feeds a workspace can keep. The database enforces the same number. */
export const MAX_FEEDS = 5;
/** New entries turned into posts in one check of one feed. Later ones wait for the next check. */
export const MAX_ITEMS_PER_CHECK = 3;
/** New entries turned into posts per feed in 24 hours, so a feed that republishes everything can't flood the account. */
export const MAX_ITEMS_PER_DAY = 6;
/** The most a feed file may weigh. Real feeds are far smaller. */
export const MAX_FEED_BYTES = 2_000_000;
/** How often the scheduled check looks at a feed. */
export const FEED_CHECK_MINUTES = 60;
/** How soon "Check now" can be pressed again for the same feed. */
export const FEED_RECHECK_SECONDS = 120;

const MAX_ITEMS = 60;
const MAX_BLOCK = 200_000;

export type FeedMode = "draft" | "queue";

export interface FeedItem {
  /** What tells this entry apart from the others in its feed. */
  guid: string;
  title: string;
  /** An https or http link to the entry, or null when the feed gives none. */
  link: string | null;
  summary: string;
  publishedAt: string | null;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, body: string) => {
    if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? whole;
    const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("").trimEnd();
}

/**
 * `text` without its `<name>...</name>` elements, contents included. Found by
 * position, so thousands of opening tags with no closing one cost one pass.
 * An opening tag that is never closed is left for the tag stripper.
 */
function dropElements(text: string, name: string): string {
  const lower = text.toLowerCase();
  const open = `<${name}`;
  const close = `</${name}`;
  let out = "";
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start === -1) break;
    const after = lower[start + open.length];
    if (after !== ">" && after !== "/" && !/\s/.test(after ?? "")) {
      out += text.slice(at, start + open.length);
      at = start + open.length;
      continue;
    }
    const end = lower.indexOf(close, start + open.length);
    // Nothing closes from here on, so nothing further can be removed.
    if (end === -1) break;
    const closed = lower.indexOf(">", end);
    if (closed === -1) break;
    out += `${text.slice(at, start)} `;
    at = closed + 1;
  }
  return out + text.slice(at);
}

/** Plain text from a feed field: CDATA unwrapped, markup removed, entities decoded, white space collapsed. */
function plain(raw: string, max: number): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const decoded = decode(unwrapped);
  // Feed bodies are often HTML, escaped or in CDATA, so tags are removed after decoding. What is left is decoded once more for entities inside that HTML.
  const text = decode(dropElements(dropElements(decoded, "script"), "style").replace(/<[^>]{0,2000}>/g, " "));
  return cut(text.replace(/\s+/g, " ").trim(), max);
}

/** The pieces of `xml` between `<name ...>` and `</name>`, found by position so a broken feed can't make this slow. */
function blocks(xml: string, name: string): string[] {
  const lower = xml.toLowerCase();
  const open = `<${name}`;
  const close = `</${name}>`;
  const found: string[] = [];
  let at = 0;
  while (found.length < MAX_ITEMS) {
    const start = lower.indexOf(open, at);
    if (start === -1) break;
    const after = lower[start + open.length];
    // `<item` must be the whole tag name: not `<items>` and not `<itemref>`.
    if (after !== ">" && after !== "/" && !/\s/.test(after ?? "")) {
      at = start + open.length;
      continue;
    }
    const bodyStart = lower.indexOf(">", start);
    const end = bodyStart === -1 ? -1 : lower.indexOf(close, bodyStart);
    if (end === -1) break;
    found.push(xml.slice(bodyStart + 1, Math.min(end, bodyStart + 1 + MAX_BLOCK)));
    at = end + close.length;
  }
  return found;
}

/**
 * The inside of the first `<name>...</name>` in `block`, or "" when there is
 * none. Found by position, never by a backtracking pattern, so a feed full of
 * unclosed tags costs one pass and not one pass per tag.
 */
function field(block: string, name: string): string {
  const lower = block.toLowerCase();
  const open = `<${name.toLowerCase()}`;
  const close = `</${name.toLowerCase()}`;
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start === -1) return "";
    const after = lower[start + open.length];
    if (after !== ">" && !/\s/.test(after ?? "")) {
      at = start + open.length;
      continue;
    }
    const bodyStart = lower.indexOf(">", start);
    if (bodyStart === -1) return "";
    // `<name ... />` has nothing inside.
    if (lower[bodyStart - 1] === "/") {
      at = bodyStart + 1;
      continue;
    }
    let from = bodyStart + 1;
    for (;;) {
      const end = lower.indexOf(close, from);
      // No closing tag anywhere after this point: no later opening tag can have one either.
      if (end === -1) return "";
      let next = end + close.length;
      while (/\s/.test(lower[next] ?? "")) next++;
      if (lower[next] === ">") return block.slice(bodyStart + 1, end);
      from = end + close.length;
    }
  }
}

function firstField(block: string, names: readonly string[]): string {
  for (const name of names) {
    const value = field(block, name);
    if (value.trim()) return value;
  }
  return "";
}

/** An Atom entry's link: the `alternate` one, or the first with no `rel`. */
function atomLink(block: string): string {
  let fallback = "";
  for (const tag of block.match(/<link\b[^>]{0,2000}>/gi) ?? []) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const value = decode(href?.[1] ?? href?.[2] ?? "").trim();
    if (!value) continue;
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const kind = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase();
    if (kind === "alternate") return value;
    if (!kind && !fallback) fallback = value;
  }
  return fallback;
}

/** An absolute http(s) link, read against the feed's own address. Null for anything else. */
function absoluteLink(value: string, base: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const text = url.toString();
    return text.length <= 600 ? text : null;
  } catch {
    return null;
  }
}

function isoDate(value: string): string | null {
  const text = plain(value, 100);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/**
 * Reads an RSS, RDF or Atom feed. Tolerant on purpose: real feeds are often
 * not valid XML, and all that is needed from each entry is a title, a link
 * and something to tell it apart. Returns null when the text is not a feed.
 */
export function parseFeed(xml: string, feedUrl: string): ParsedFeed | null {
  const text = xml.length > MAX_FEED_BYTES ? xml.slice(0, MAX_FEED_BYTES) : xml;
  const head = text.slice(0, 4000).toLowerCase();
  // `<feed` as a whole tag name: an RSS feed may carry `<feedburner:info>` in its head.
  const rss = /<(rss|rdf:rdf)[\s>]/.test(head);
  const atom = !rss && /<feed[\s>]/.test(head);
  if (!atom && !rss) return null;

  const entries = blocks(text, atom ? "entry" : "item");
  const firstEntry = text.toLowerCase().indexOf(atom ? "<entry" : "<item");
  const top = firstEntry === -1 ? text : text.slice(0, firstEntry);
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  for (const block of entries) {
    const title = plain(field(block, "title"), 300);
    const rawLink = atom ? atomLink(block) : plain(field(block, "link"), 600) || atomLink(block);
    const link = absoluteLink(rawLink, feedUrl);
    const id = plain(atom ? field(block, "id") : field(block, "guid"), 600);
    const guid = cut(id || link || title, 600);
    if (!guid || (!title && !link) || seen.has(guid)) continue;
    seen.add(guid);
    items.push({
      guid,
      title: title || link || "",
      link,
      summary: plain(firstField(block, atom ? ["summary", "content"] : ["description", "content:encoded"]), 1200),
      publishedAt: isoDate(firstField(block, atom ? ["published", "updated"] : ["pubDate", "dc:date"])),
    });
  }
  return { title: plain(field(top, "title"), 200), items };
}

/** The entries not seen before, oldest first, so posts go out in the order things were published. */
export function newItems(items: readonly FeedItem[], knownGuids: ReadonlySet<string>): FeedItem[] {
  // Feeds list newest first. Reversing keeps that order for entries with no date.
  const fresh = items.filter((item) => !knownGuids.has(item.guid)).reverse();
  return fresh
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const at = a.item.publishedAt ? Date.parse(a.item.publishedAt) : null;
      const bt = b.item.publishedAt ? Date.parse(b.item.publishedAt) : null;
      return at !== null && bt !== null && at !== bt ? at - bt : a.index - b.index;
    })
    .map((entry) => entry.item);
}

/** What the AI writer is told about an entry, within the length it accepts. */
export function describeItem(item: FeedItem): string {
  const lead = `New post on my site: "${item.title}".`;
  return cut(item.summary ? `${lead} ${item.summary}` : lead, SHIPPED_MAX);
}

/** The entry's link when it can go in a post: https only. */
export function itemLink(item: FeedItem): string | undefined {
  return item.link && isHttpsLink(item.link) && item.link.length <= 500 ? item.link : undefined;
}

/** A post written without the AI writer: the entry's title, and its link where a link can be tapped. */
export function plainPost(item: FeedItem, network: SocialNetwork): { caption: string; title: string } {
  const caps = CAPABILITIES[network];
  const limit = Math.min(2200, caps.maxCaptionLength);
  const link = itemLink(item);
  const caption =
    link && LINK_WORKS[network] ? `${cut(item.title, limit - [...link].length - 2)}\n\n${link}` : cut(item.title, limit);
  return { caption, title: caps.requiresTitle ? cut(item.title, SHIPPED_TITLE_MAX) : "" };
}

// ---------------------------------------------------------------- address checks

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  PRIVATE.addSubnet(net, bits, "ipv4");
}
for (const [net, bits] of [
  ["::", 127], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(net, bits, "ipv6");
}

/** True for an address on the open internet. Private, loopback, link-local and reserved ranges are not. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE.check(address, "ipv4");
  if (family !== 6) return false;
  // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address it is.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicAddress(mapped[1]!);
  if (/^::ffff:/i.test(address)) return false;
  return !PRIVATE.check(address, "ipv6");
}

/**
 * Checks an address a creator typed for their feed: https, a real host name
 * (not a bare IP address or a local name), the usual port, no sign-in part.
 * Returns the tidied address, or a sentence saying what is wrong.
 */
export function checkFeedUrl(value: string): { ok: true; url: string } | { ok: false; error: string } {
  const text = value.trim();
  if (text.length > 500) return { ok: false, error: "Keep the feed address under 500 characters." };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "That isn't a web address. It should look like https://yoursite.com/feed.xml." };
  }
  if (url.protocol !== "https:" || /\s/.test(text)) return { ok: false, error: "The feed address must start with https://." };
  if (url.username || url.password) return { ok: false, error: "The feed address can't include a user name or password." };
  if (url.port && url.port !== "443") return { ok: false, error: "The feed address can't use a custom port." };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || /\.(local|localhost|internal|lan|home|test|invalid)$/.test(host)) {
    return { ok: false, error: "The feed address must be a public website." };
  }
  url.hash = "";
  const tidy = url.toString();
  if (tidy.length < 12 || tidy.length > 500) return { ok: false, error: "That feed address isn't valid." };
  return { ok: true, url: tidy };
}

/**
 * How an entry's accounts on one network share posts. In queue mode, accounts
 * with posting times get one post that is queued and accounts without get
 * another that waits as a draft, because queueing a post schedules every
 * account on it. A network that needs a picture or video can't go out as text,
 * so its post always waits as a draft.
 */
export function splitForQueue<T extends { id: string }>(
  targets: readonly T[],
  queueing: boolean,
  queueable: ReadonlySet<string>,
): { targets: T[]; queue: boolean }[] {
  if (!queueing) return targets.length ? [{ targets: [...targets], queue: false }] : [];
  const timed = targets.filter((t) => queueable.has(t.id));
  const untimed = targets.filter((t) => !queueable.has(t.id));
  return [
    { targets: timed, queue: true },
    { targets: untimed, queue: false },
  ].filter((g) => g.targets.length > 0);
}
