"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { SocialNetwork } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { TONES, TONE_LABELS, type Tone } from "@/lib/ai/captions";
import { isHttpsLink, SHIPPED_MAX, SHIPPED_TITLE_MAX, shippedNetworks, type ShippedDraft } from "@/lib/ai/shipped";
import { createPost } from "../posts/actions";
import { draftShipped } from "./actions";

export interface ShippedAccount {
  id: string;
  network: SocialNetwork;
  name: string;
  networkName: string;
  /** The network won't take a post without a picture or video. */
  needsMedia: boolean;
  captionLimit: number;
  /** The account has weekly posting times. */
  hasQueue: boolean;
}

type When = "queue" | "now" | "draft";
type Answer = { state: "open" } | { state: "saving" } | { state: "skipped" } | { state: "saved"; postId: string; when: When } | { state: "open"; error: string; issues?: string[] };

interface Card extends ShippedDraft {
  when: When;
  answer: Answer;
}

const WHEN_LABELS: Record<When, string> = {
  queue: "Approve and add to queue",
  now: "Approve and post now",
  draft: "Approve and save as draft",
};

/** One sentence in, one draft per network out. Each draft is saved or posted only when the creator approves it. */
export function ShippedMaker({ accounts, campaigns }: { accounts: ShippedAccount[]; campaigns: { id: string; name: string }[] }) {
  const [shipped, setShipped] = useState("");
  const [link, setLink] = useState("");
  const [tone, setTone] = useState<Tone>("friendly");
  const [campaignId, setCampaignId] = useState("");
  const [picked, setPicked] = useState<string[]>(accounts.map((a) => a.id));
  const [cards, setCards] = useState<Card[]>([]);
  /** The accounts and campaign the drafts on screen were written for. */
  const [writtenFor, setWrittenFor] = useState<{ accountIds: string[]; campaignId: string }>({ accountIds: [], campaignId: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pickedAccounts = accounts.filter((a) => picked.includes(a.id));
  const linkText = link.trim();
  const linkOk = !linkText || isHttpsLink(linkText);
  const unanswered = cards.some((c) => c.answer.state === "open" || c.answer.state === "saving");
  // New drafts replace the cards, so a save in flight and a rewrite never overlap: its answer would land on the wrong draft.
  const saving = cards.some((c) => c.answer.state === "saving");

  const accountsFor = (network: SocialNetwork, ids = writtenFor.accountIds) => accounts.filter((a) => a.network === network && ids.includes(a.id));

  function write() {
    if (saving) return;
    setError(null);
    const networks = shippedNetworks(pickedAccounts.map((a) => a.network));
    start(async () => {
      try {
        const result = await draftShipped({ shipped, link: linkText || undefined, tone, networks });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setWrittenFor({ accountIds: picked, campaignId });
        setCards(
          result.drafts.map((draft) => {
            const targets = accountsFor(draft.network, picked);
            const needsMedia = targets.some((a) => a.needsMedia);
            const when: When = needsMedia ? "draft" : targets.some((a) => a.hasQueue) ? "queue" : "draft";
            return { ...draft, when, answer: { state: "open" } };
          }),
        );
      } catch {
        setError("Couldn't reach the AI writer. Check your connection and try again.");
      }
    });
  }

  const patch = (network: SocialNetwork, change: Partial<Card>) =>
    setCards((all) => all.map((c) => (c.network === network ? { ...c, ...change } : c)));

  async function approve(card: Card) {
    if (pending) return;
    patch(card.network, { answer: { state: "saving" } });
    try {
      const result = await createPost({
        caption: card.caption,
        title: card.title || undefined,
        visibility: "public",
        connectionIds: accountsFor(card.network).map((a) => a.id),
        media: [],
        campaignId: writtenFor.campaignId || null,
        when: { mode: card.when },
      });
      patch(card.network, {
        answer: result.ok ? { state: "saved", postId: result.postId, when: card.when } : { state: "open", error: result.error, issues: result.issues },
      });
    } catch {
      patch(card.network, { answer: { state: "open", error: "Couldn't save that. Check your connection and try again." } });
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div className={`${ui.card} space-y-4`}>
        <div>
          <label htmlFor="shipped-what" className={ui.label}>What did you ship?</label>
          <textarea
            id="shipped-what"
            value={shipped}
            onChange={(e) => setShipped(e.target.value)}
            rows={3}
            maxLength={SHIPPED_MAX}
            className={ui.input}
            placeholder="For example: We shipped dark mode, and resumes now export to PDF in one tap"
          />
        </div>
        <div>
          <label htmlFor="shipped-link" className={ui.label}>Link (optional)</label>
          <input
            id="shipped-link"
            type="url"
            inputMode="url"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            maxLength={500}
            className={ui.input}
            placeholder="https://"
            aria-describedby="shipped-link-help"
          />
          <p id="shipped-link-help" className="mt-1.5 text-xs text-muted">
            Added to LinkedIn, Facebook and YouTube drafts. TikTok and Instagram captions can&apos;t carry a link people can tap, so those drafts point to your profile.
          </p>
          {linkOk ? null : <p role="alert" className={`${ui.error} mt-2`}>The link must start with https:// and have no spaces.</p>}
        </div>
        <fieldset>
          <legend className={ui.label}>Write a draft for</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {accounts.map((a) => (
              <label key={a.id} className="flex min-h-11 items-center gap-2 text-sm text-ink">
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
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="shipped-tone" className={ui.label}>Tone</label>
            <select id="shipped-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={ui.input}>
              {TONES.map((t) => (
                <option key={t} value={t}>{TONE_LABELS[t]}</option>
              ))}
            </select>
          </div>
          {campaigns.length ? (
            <div>
              <label htmlFor="shipped-campaign" className={ui.label}>Campaign (optional)</label>
              <select id="shipped-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className={ui.input}>
                <option value="">None</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          ) : null}
          <button
            type="button"
            className={ui.primary}
            disabled={pending || saving || shipped.trim().length < 3 || !linkOk || pickedAccounts.length === 0}
            onClick={write}
          >
            {pending ? "Writing…" : cards.length ? "Write new drafts" : "Write my drafts"}
          </button>
        </div>
        {cards.length && unanswered ? <p className="text-xs text-muted">Writing new drafts replaces the ones below that you haven&apos;t approved.</p> : null}
        {error ? <p role="alert" className={ui.error}>{error}</p> : null}
      </div>

      <div aria-live="polite" className="space-y-4">
        {cards.map((card) => {
          const targets = accountsFor(card.network);
          const first = targets[0];
          if (!first) return null;
          const needsMedia = first.needsMedia;
          const count = [...card.caption].length;
          const over = count > first.captionLimit;
          const titleMissing = card.network === "youtube" && !card.title.trim();
          const choices: When[] = needsMedia ? ["draft"] : [...(targets.some((a) => a.hasQueue) ? (["queue"] as const) : []), "now", "draft"];
          return (
            <section key={card.network} className={ui.card} aria-label={`${first.networkName} draft`}>
              <h2 className={`${ui.h2} mb-1`}>{first.networkName}</h2>
              <p className="mb-3 text-sm text-muted">For {targets.map((a) => a.name).join(", ")}</p>
              {card.answer.state === "saved" ? (
                <div className="space-y-3">
                  <p className="whitespace-pre-wrap text-sm text-ink">{card.caption}</p>
                  <p className={ui.note}>
                    {card.answer.when === "now"
                      ? "Approved. It is going out now."
                      : card.answer.when === "queue"
                        ? "Approved. It is in your queue for the next open posting time."
                        : needsMedia
                          ? `Approved and saved as a draft. ${first.networkName} needs a ${card.network === "instagram" ? "picture or video" : "video"} before it can be posted.`
                          : "Approved and saved as a draft."}
                  </p>
                  <Link href={`/posts/${card.answer.postId}/edit`} className={ui.secondary}>
                    {card.answer.when === "draft" ? (needsMedia ? "Open the draft to add it" : "Open the draft") : "Open the post"}
                  </Link>
                </div>
              ) : card.answer.state === "skipped" ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-sm text-muted">Skipped. Nothing was saved.</p>
                  <button type="button" className={ui.secondary} onClick={() => patch(card.network, { answer: { state: "open" } })}>Bring it back</button>
                </div>
              ) : (
                <div className="space-y-3">
                  {card.network === "youtube" ? (
                    <div>
                      <label htmlFor={`shipped-title-${card.network}`} className={ui.label}>Title</label>
                      <input
                        id={`shipped-title-${card.network}`}
                        value={card.title}
                        onChange={(e) => patch(card.network, { title: e.target.value })}
                        maxLength={SHIPPED_TITLE_MAX}
                        className={ui.input}
                        disabled={card.answer.state === "saving"}
                      />
                    </div>
                  ) : null}
                  <div>
                    <label htmlFor={`shipped-caption-${card.network}`} className={ui.label}>{card.network === "youtube" ? "Description" : "Caption"}</label>
                    <textarea
                      id={`shipped-caption-${card.network}`}
                      value={card.caption}
                      onChange={(e) => patch(card.network, { caption: e.target.value })}
                      rows={7}
                      className={ui.input}
                      disabled={card.answer.state === "saving"}
                    />
                    <p className={`mt-1.5 text-xs ${over ? "text-spectrum-red" : "text-muted"}`}>
                      {count.toLocaleString("en-US")} of {first.captionLimit.toLocaleString("en-US")} characters
                    </p>
                  </div>
                  {needsMedia ? (
                    <p className="text-sm text-body">
                      {first.networkName} needs a {card.network === "instagram" ? "picture or video" : "video"}, so approving saves this as a draft. Add it there, then post.
                    </p>
                  ) : (
                    <div>
                      <label htmlFor={`shipped-when-${card.network}`} className={ui.label}>When you approve</label>
                      <select
                        id={`shipped-when-${card.network}`}
                        value={card.when}
                        onChange={(e) => patch(card.network, { when: e.target.value as When })}
                        className={ui.input}
                        disabled={card.answer.state === "saving"}
                      >
                        {choices.map((w) => (
                          <option key={w} value={w}>
                            {w === "queue" ? "Add to the queue (next open posting time)" : w === "now" ? "Post now" : "Save as a draft"}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {"error" in card.answer ? (
                    <div role="alert" className={ui.error}>
                      <p>{card.answer.error}</p>
                      {card.answer.issues?.length ? (
                        <ul className="mt-1 list-disc pl-5">
                          {card.answer.issues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      className={ui.primary}
                      disabled={pending || card.answer.state === "saving" || !card.caption.trim() || over || titleMissing}
                      onClick={() => void approve(card)}
                    >
                      {card.answer.state === "saving" ? "Saving…" : WHEN_LABELS[card.when]}
                    </button>
                    <button
                      type="button"
                      className={ui.secondary}
                      disabled={card.answer.state === "saving"}
                      onClick={() => patch(card.network, { answer: { state: "skipped" } })}
                    >
                      Skip
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })}
        {cards.length ? <p className="text-xs text-muted">AI drafts can get things wrong. Read each one before you approve it.</p> : null}
      </div>
    </div>
  );
}
