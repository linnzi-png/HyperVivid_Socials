import "server-only";
import { lookup } from "node:dns/promises";
import { checkFeedUrl, isPublicAddress, MAX_FEED_BYTES, parseFeed, type ParsedFeed } from "./feeds";

export type FeedFetch = { ok: true; feed: ParsedFeed; url: string } | { ok: false; error: string };

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

/** True when every address the host name resolves to is on the open internet. */
async function resolvesPublic(hostname: string): Promise<boolean> {
  try {
    const addresses = await lookup(hostname, { all: true });
    return addresses.length > 0 && addresses.every((a) => isPublicAddress(a.address));
  } catch {
    return false;
  }
}

async function readCapped(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FEED_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

/**
 * Downloads and reads a creator's feed. The address is theirs to choose, so
 * this only ever talks to public websites over https: each hop is checked
 * (address shape, then what the name resolves to) before it is requested,
 * redirects are followed by hand so each one gets the same checks, and the
 * download is capped in time and size. Nothing from the feed is trusted.
 */
export async function fetchFeed(address: string): Promise<FeedFetch> {
  let current = address;
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const checked = checkFeedUrl(current);
      if (!checked.ok) return hop === 0 ? checked : { ok: false, error: "The feed sends us to an address we can't read." };
      const url = new URL(checked.url);
      if (!(await resolvesPublic(url.hostname))) {
        return { ok: false, error: "We couldn't find that website, or it isn't a public one." };
      }
      const response = await fetch(url, {
        redirect: "manual",
        signal: deadline,
        headers: { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5", "user-agent": "AmplividFeedReader/1.0 (+https://amplivid.com)" },
        cache: "no-store",
      });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        await response.body?.cancel();
        if (!next) return { ok: false, error: "The feed address redirects nowhere." };
        current = new URL(next, url).toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, error: `The website answered with an error (${response.status}) for that address.` };
      }
      const text = await readCapped(response);
      if (text === null) return { ok: false, error: "That feed is too large to read." };
      const feed = parseFeed(text, url.toString());
      if (!feed) return { ok: false, error: "That address isn't an RSS or Atom feed. Look for a link called RSS or Feed on your site." };
      return { ok: true, feed, url: url.toString() };
    }
    return { ok: false, error: "The feed address redirects too many times." };
  } catch {
    return { ok: false, error: "We couldn't reach that feed. Check the address and try again." };
  }
}
