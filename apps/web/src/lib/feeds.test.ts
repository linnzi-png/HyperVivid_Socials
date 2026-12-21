import { describe, expect, it } from "vitest";
import { checkFeedUrl, describeItem, isPublicAddress, itemLink, newItems, parseFeed, plainPost, splitForQueue, type FeedItem } from "./feeds";

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>Acme &amp; Co blog</title>
  <link>https://acme.example/</link>
  <item>
    <title><![CDATA[Version 2 is out]]></title>
    <link>https://acme.example/blog/v2</link>
    <guid isPermaLink="false">post-2</guid>
    <pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate>
    <description>&lt;p&gt;Faster &amp;amp; simpler.&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;</description>
  </item>
  <item>
    <title>Hello world</title>
    <link>/blog/hello</link>
    <pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate>
    <content:encoded><![CDATA[<p>First   post.</p>]]></content:encoded>
  </item>
  <item><description>No title and no link</description></item>
</channel>
</rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Changelog</title>
  <link href="https://app.example/changelog"/>
  <entry>
    <title type="html">Dark mode &#8212; finally</title>
    <id>tag:app.example,2026:3</id>
    <link rel="self" href="https://app.example/api/3"/>
    <link rel="alternate" href="https://app.example/changelog/3"/>
    <updated>2026-12-16T09:00:00Z</updated>
    <summary>You asked, we built it.</summary>
  </entry>
  <entry>
    <title>Bug fixes</title>
    <id>tag:app.example,2026:2</id>
    <link href="https://app.example/changelog/2"/>
    <published>2026-12-10T09:00:00Z</published>
  </entry>
</feed>`;

describe("parseFeed", () => {
  it("reads an RSS feed", () => {
    const feed = parseFeed(RSS, "https://acme.example/feed.xml")!;
    expect(feed.title).toBe("Acme & Co blog");
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0]).toEqual({
      guid: "post-2",
      title: "Version 2 is out",
      link: "https://acme.example/blog/v2",
      summary: "Faster & simpler.",
      publishedAt: "2026-12-15T10:00:00.000Z",
    });
  });

  it("makes a relative link absolute and falls back to the link as the id", () => {
    const item = parseFeed(RSS, "https://acme.example/feed.xml")!.items[1]!;
    expect(item.link).toBe("https://acme.example/blog/hello");
    expect(item.guid).toBe("https://acme.example/blog/hello");
    expect(item.summary).toBe("First post.");
  });

  it("reads an Atom feed and prefers the alternate link", () => {
    const feed = parseFeed(ATOM, "https://app.example/feed.atom")!;
    expect(feed.title).toBe("Changelog");
    expect(feed.items.map((i) => i.link)).toEqual(["https://app.example/changelog/3", "https://app.example/changelog/2"]);
    expect(feed.items[0]!.title).toBe("Dark mode — finally");
    expect(feed.items[0]!.publishedAt).toBe("2026-12-16T09:00:00.000Z");
    expect(feed.items[1]!.publishedAt).toBe("2026-12-10T09:00:00.000Z");
  });

  it("says no to a page that isn't a feed", () => {
    expect(parseFeed("<!doctype html><html><body>Hi</body></html>", "https://a.example/")).toBeNull();
    expect(parseFeed("", "https://a.example/")).toBeNull();
  });

  it("drops links that aren't web links and entries listed twice", () => {
    const xml = `<rss><channel>
      <item><title>One</title><link>javascript:alert(1)</link><guid>a</guid></item>
      <item><title>One again</title><link>https://a.example/1</link><guid>a</guid></item>
    </channel></rss>`;
    const feed = parseFeed(xml, "https://a.example/feed")!;
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]!.link).toBeNull();
  });

  it("stops at an entry that never closes, and stays quick on a hostile file", () => {
    const hostile = `<rss><channel>${"<item><title>x".repeat(50_000)}`;
    const started = Date.now();
    expect(parseFeed(hostile, "https://a.example/feed")!.items).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("does not mistake <items> for an entry", () => {
    const xml = `<rdf:RDF><channel><items><x/></items></channel><item><title>T</title><link>https://a.example/t</link></item></rdf:RDF>`;
    expect(parseFeed(xml, "https://a.example/feed")!.items.map((i) => i.title)).toEqual(["T"]);
  });
});

const item = (guid: string, publishedAt: string | null = null): FeedItem => ({ guid, title: guid, link: null, summary: "", publishedAt });

describe("newItems", () => {
  it("keeps only unseen entries, oldest first", () => {
    const items = [item("c", "2026-12-03T00:00:00Z"), item("b", "2026-12-02T00:00:00Z"), item("a", "2026-12-01T00:00:00Z")];
    expect(newItems(items, new Set(["a"])).map((i) => i.guid)).toEqual(["b", "c"]);
  });

  it("without dates, treats the feed as newest first", () => {
    expect(newItems([item("new"), item("old")], new Set()).map((i) => i.guid)).toEqual(["old", "new"]);
  });
});

describe("posts from an entry", () => {
  const entry: FeedItem = { guid: "g", title: "Version 2 is out", link: "https://acme.example/blog/v2", summary: "Faster.", publishedAt: null };

  it("describes the entry for the AI writer within its limit", () => {
    expect(describeItem(entry)).toBe('New post on my site: "Version 2 is out". Faster.');
    expect([...describeItem({ ...entry, summary: "x".repeat(2000) })].length).toBeLessThanOrEqual(500);
  });

  it("only offers an https link", () => {
    expect(itemLink(entry)).toBe("https://acme.example/blog/v2");
    expect(itemLink({ ...entry, link: "http://acme.example/blog/v2" })).toBeUndefined();
    expect(itemLink({ ...entry, link: null })).toBeUndefined();
  });

  it("writes a plain post with the link where it can be tapped", () => {
    expect(plainPost(entry, "linkedin")).toEqual({ caption: "Version 2 is out\n\nhttps://acme.example/blog/v2", title: "" });
    expect(plainPost(entry, "tiktok").caption).toBe("Version 2 is out");
    expect(plainPost(entry, "youtube").title).toBe("Version 2 is out");
  });
});

/** The address cloud hosts answer their own settings on. */
const LINK_LOCAL = ["169", "254", "169", "254"].join(".");

describe("isPublicAddress", () => {
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"])("accepts %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", LINK_LOCAL, "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "not-an-ip", "",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe("checkFeedUrl", () => {
  it("accepts a public https address and drops the fragment", () => {
    expect(checkFeedUrl(" https://Acme.example/feed.xml#top ")).toEqual({ ok: true, url: "https://acme.example/feed.xml" });
  });

  it.each([
    "http://acme.example/feed", "ftp://acme.example/feed", "acme.example/feed", "https://127.0.0.1/feed", "https://[::1]/feed",
    "https://localhost/feed", "https://printer.local/feed", "https://user:pw@acme.example/feed", "https://acme.example:8443/feed",
    "https://intranet/feed",
  ])("refuses %s", (value) => {
    expect(checkFeedUrl(value).ok).toBe(false);
  });
});

describe("parseFeed on broken feeds", () => {
  it("stays fast when entries are full of opening tags that never close", () => {
    const entry = `<item><guid>g</guid><link>https://acme.example/post</link>${"<title>".repeat(28_000)}</item>`;
    const xml = `<rss><channel>${Array.from({ length: 10 }, (_, i) => entry.replace("<guid>g", `<guid>g${i}`)).join("")}</channel></rss>`;
    const started = performance.now();
    const feed = parseFeed(xml, "https://acme.example/feed.xml");
    expect(performance.now() - started).toBeLessThan(1500);
    expect(feed?.items).toHaveLength(10);
  });

  it("reads a field past look-alike and self-closing tags", () => {
    const xml = `<rss><channel><item><titles>no</titles><title/><title type="x">Real &amp; true</title ><guid>1</guid></item></channel></rss>`;
    expect(parseFeed(xml, "https://acme.example/feed.xml")?.items[0]?.title).toBe("Real & true");
  });
});

describe("parseFeed, more broken or unusual feeds", () => {
  it("reads an RSS feed that has a feedburner tag in its head", () => {
    const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:feedburner="x"><channel><title>Blog</title><feedburner:info uri="blog"/><item><title>One</title><link>https://acme.example/1</link></item></channel></rss>`;
    const feed = parseFeed(xml, "https://acme.example/feed.xml");
    expect(feed?.items.map((i) => i.title)).toEqual(["One"]);
  });

  it("stays fast on a summary full of script tags that never close, and still removes closed ones", () => {
    const junk = "&lt;script&gt;".repeat(12_000);
    const xml = `<rss><channel>${Array.from({ length: 10 }, (_, i) => `<item><title>T</title><link>https://acme.example/a${i}</link><description>${junk}</description></item>`).join("")}<item><title>U</title><link>https://acme.example/2</link><description>Hi &lt;script&gt;alert(1)&lt;/script&gt;there &lt;scripts&gt;kept&lt;/scripts&gt;</description></item></channel></rss>`;
    const started = performance.now();
    const feed = parseFeed(xml, "https://acme.example/feed.xml");
    expect(performance.now() - started).toBeLessThan(1500);
    expect(feed?.items.at(-1)?.summary).toBe("Hi there kept");
  });
});

describe("splitForQueue", () => {
  const a = { id: "a" };
  const b = { id: "b" };
  it("keeps one draft post when the feed only drafts", () => {
    expect(splitForQueue([a, b], false, new Set(["a"]))).toEqual([{ targets: [a, b], queue: false }]);
  });
  it("queues accounts with posting times and leaves the others in their own draft", () => {
    expect(splitForQueue([a, b], true, new Set(["a"]))).toEqual([
      { targets: [a], queue: true },
      { targets: [b], queue: false },
    ]);
  });
  it("makes no empty post", () => {
    expect(splitForQueue([a, b], true, new Set(["a", "b"]))).toEqual([{ targets: [a, b], queue: true }]);
    expect(splitForQueue([a], true, new Set())).toEqual([{ targets: [a], queue: false }]);
    expect(splitForQueue([], true, new Set())).toEqual([]);
  });
});
