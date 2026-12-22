"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { TONES, TONE_LABELS, type Tone } from "@/lib/ai/captions";
import type { FeedMode } from "@/lib/feeds";
import type { FeedView } from "@/lib/feeds-data";
import { addFeed, checkFeedNow, removeFeed, setFeedEnabled, type FeedResult } from "./actions";

interface Account {
  id: string;
  name: string;
  networkName: string;
  /** The network won't take a post without a picture or video. */
  needsMedia: boolean;
  /** The account has weekly posting times. */
  hasQueue: boolean;
}

const MODE_LABELS: Record<FeedMode, string> = {
  draft: "Save each new entry as a draft for me to approve",
  queue: "Add each new entry to my queue",
};

function when(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
  } catch {
    return new Date(iso).toUTCString();
  }
}

export function Feeds({
  feeds, accounts, campaigns, aiOn, maxFeeds, timeZone,
}: {
  feeds: FeedView[];
  accounts: Account[];
  campaigns: { id: string; name: string }[];
  aiOn: boolean;
  maxFeeds: number;
  timeZone: string;
}) {
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<FeedMode>("draft");
  const [tone, setTone] = useState<Tone>("friendly");
  const [campaignId, setCampaignId] = useState("");
  const [picked, setPicked] = useState<string[]>(accounts.map((a) => a.id));
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string; feedId?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pickedAccounts = accounts.filter((a) => picked.includes(a.id));
  const full = feeds.length >= maxFeeds;
  const accountName = (id: string) => {
    const account = accounts.find((a) => a.id === id);
    return account ? `${account.name} (${account.networkName})` : null;
  };

  function run(key: string, feedId: string | undefined, action: () => Promise<FeedResult>, after?: () => void) {
    if (pending) return;
    setNotice(null);
    setBusy(key);
    start(async () => {
      try {
        const result = await action();
        if (result.ok) {
          after?.();
          if (result.message) setNotice({ kind: "ok", text: result.message, feedId });
        } else {
          setNotice({ kind: "error", text: result.error, feedId });
        }
      } catch {
        setNotice({ kind: "error", text: "Couldn't reach Amplivid. Check your connection and try again.", feedId });
      } finally {
        setBusy(null);
      }
    });
  }

  return (
    <div className="max-w-3xl space-y-6">
      {feeds.length > 0 && (
        <ul className="space-y-4">
          {feeds.map((feed) => {
            const names = feed.connectionIds.map(accountName).filter((n): n is string => n !== null);
            return (
              <li key={feed.id} className={`${ui.card} space-y-3`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className={ui.h2}>{feed.title || "Your feed"}</h2>
                    <p className="break-all text-sm text-muted">{feed.url}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${feed.enabled ? "bg-cyan/15 text-cyan" : "bg-raised text-muted"}`}>
                    {feed.enabled ? "On" : "Paused"}
                  </span>
                </div>
                <p className="text-sm text-body">
                  {feed.mode === "queue" ? "New entries go to your queue" : "New entries are saved as drafts"}
                  {names.length ? ` for ${names.join(", ")}.` : ". None of its accounts is connected any more."}
                </p>
                <p className="text-sm text-muted">
                  {feed.lastCheckedAt ? `Last checked ${when(feed.lastCheckedAt, timeZone)}.` : "Not checked yet."}
                </p>
                {feed.lastError && <p className={ui.error}>{feed.lastError}</p>}
                {feed.recent.length > 0 && (
                  <ul className="space-y-1.5 border-t border-line pt-3 text-sm">
                    {feed.recent.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-ink">{item.title || item.link || "Untitled entry"}</span>
                        {item.status === "drafted" && item.postIds.map((id, index) => (
                          <Link key={id} href={`/posts/${id}/edit`} className="text-cyan hover:underline">
                            {item.postIds.length > 1 ? `Post ${index + 1}` : "Open the post"}
                          </Link>
                        ))}
                        {item.status === "failed" && <span className="text-spectrum-red">{item.error ?? "Couldn't make posts."}</span>}
                        {item.status === "working" && <span className="text-muted">Being written…</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {notice?.feedId === feed.id && <p className={notice.kind === "ok" ? ui.note : ui.error} role="status">{notice.text}</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={ui.secondary} disabled={pending || !feed.enabled} onClick={() => run(`check:${feed.id}`, feed.id, () => checkFeedNow(feed.id))}>
                    {busy === `check:${feed.id}` ? "Checking…" : "Check now"}
                  </button>
                  <button type="button" className={ui.secondary} disabled={pending} onClick={() => run(`switch:${feed.id}`, feed.id, () => setFeedEnabled(feed.id, !feed.enabled))}>
                    {feed.enabled ? "Pause" : "Switch on"}
                  </button>
                  <button type="button" className={ui.danger} disabled={pending} onClick={() => run(`remove:${feed.id}`, feed.id, () => removeFeed(feed.id))}>
                    {busy === `remove:${feed.id}` ? "Removing…" : "Remove"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {accounts.length === 0 ? (
        <p className={ui.note}>None of your accounts is connected right now. <Link href="/accounts" className="underline">Connect an account</Link> to follow another feed.</p>
      ) : full ? (
        <p className={ui.note}>You follow {maxFeeds} feeds, which is the most for now. Remove one to add another.</p>
      ) : (
        <form
          className={`${ui.card} space-y-4`}
          onSubmit={(e) => {
            e.preventDefault();
            run("add", undefined, () => addFeed({ url, mode, tone, connectionIds: picked, campaignId: campaignId || null }), () => setUrl(""));
          }}
        >
          <h2 className={ui.h2}>Follow a feed</h2>
          <div>
            <label htmlFor="feed-url" className={ui.label}>Feed address</label>
            <input
              id="feed-url"
              type="url"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://yoursite.com/feed.xml"
              maxLength={500}
              required
              className={ui.input}
            />
            <p className="mt-1.5 text-sm text-muted">The RSS or Atom link of your blog or changelog. Entries already there are not posted, only new ones.</p>
          </div>
          <fieldset>
            <legend className={ui.label}>Accounts</legend>
            <div className="space-y-2">
              {accounts.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={picked.includes(a.id)}
                    onChange={(e) => setPicked((ids) => (e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id)))}
                  />
                  {a.name} <span className="text-muted">({a.networkName})</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="feed-mode" className={ui.label}>What happens with a new entry</label>
            <select id="feed-mode" value={mode} onChange={(e) => setMode(e.target.value as FeedMode)} className={ui.input}>
              {(Object.keys(MODE_LABELS) as FeedMode[]).map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
            </select>
            {mode === "queue" && (
              <p className="mt-1.5 text-sm text-muted">
                Queued posts go out at your next open posting time without waiting for you.
                {pickedAccounts.some((a) => a.needsMedia) && " TikTok, YouTube and Instagram need a picture or video, so their posts are still saved as drafts."}
                {pickedAccounts.some((a) => !a.needsMedia && !a.hasQueue) && " Accounts with no posting times get drafts too: add times on the Queue page."}
              </p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="feed-tone" className={ui.label}>Tone</label>
              <select id="feed-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={ui.input}>
                {TONES.map((t) => <option key={t} value={t}>{TONE_LABELS[t]}</option>)}
              </select>
            </div>
            {campaigns.length > 0 && (
              <div>
                <label htmlFor="feed-campaign" className={ui.label}>Campaign</label>
                <select id="feed-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className={ui.input}>
                  <option value="">None</option>
                  {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
          </div>
          <p className="text-sm text-muted">
            {aiOn
              ? "Each entry's posts are written by AI from its title and summary, and each entry uses one of your daily AI drafts. When those run out, the post is the entry's title and link."
              : "AI writing isn't switched on, so each post is the entry's title and link."}
          </p>
          {notice && !notice.feedId && <p className={notice.kind === "ok" ? ui.note : ui.error} role="status">{notice.text}</p>}
          <button type="submit" className={ui.primary} disabled={pending || picked.length === 0 || !url.trim()}>
            {busy === "add" ? "Reading your feed…" : "Follow this feed"}
          </button>
        </form>
      )}
    </div>
  );
}
