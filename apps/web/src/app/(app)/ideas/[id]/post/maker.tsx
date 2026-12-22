"use client";

import { useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { TONES, TONE_LABELS, type Tone } from "@/lib/ai/captions";
import { withLink } from "@/lib/campaign-link";
import { splitScript, type Slide } from "@/lib/carousel";
import { tidyScenes, type PostFormat } from "@/lib/video";
import { CarouselMaker } from "../../../carousel/maker";
import { ideaToPost } from "./actions";
import { VideoMaker } from "./video-maker";

interface Account {
  id: string;
  name: string;
  networkLabel: string;
  format: PostFormat;
}

const FORMATS: { id: PostFormat; label: string; where: string; what: string }[] = [
  { id: "video", label: "Video", where: "TikTok and YouTube", what: "A short vertical video: animated text in your colors, with music." },
  { id: "carousel", label: "Carousel", where: "LinkedIn, Instagram and Facebook", what: "A set of designed slides people swipe through." },
];

interface Written {
  format: PostFormat;
  slides: Slide[];
  caption: string;
  title: string;
}

export function IdeaPostMaker({
  workspaceId,
  aiEnabled,
  idea,
  accounts,
  accountIds,
  campaignIds,
}: {
  workspaceId: string;
  aiEnabled: boolean;
  idea: { id: string; title: string; notes: string; campaignId?: string; /** The link of the idea's campaign, when it has one. */ campaignLink?: string };
  /** Connected accounts that can be posted to, each with the kind of post it takes. */
  accounts: Account[];
  accountIds: string[];
  campaignIds: string[];
}) {
  const has = (format: PostFormat) => accounts.some((a) => a.format === format);
  const [format, setFormat] = useState<PostFormat>(has("video") || !has("carousel") ? "video" : "carousel");
  const [tone, setTone] = useState<Tone>("friendly");
  const [written, setWritten] = useState<Written | null>(null);
  /** Goes up with every new draft, so the maker below starts again from it. */
  const [round, setRound] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [writing, startWriting] = useTransition();
  const ideaText = [idea.title, idea.notes].filter(Boolean).join("\n\n");

  function show(next: Written) {
    setWritten(next);
    setRound((n) => n + 1);
  }

  function withAi() {
    setError(null);
    startWriting(async () => {
      try {
        const result = await ideaToPost({ ideaId: idea.id, format, tone });
        if (result.ok) show({ format, slides: result.slides, caption: result.caption, title: result.title });
        else setError(result.error);
      } catch {
        setError("Couldn't reach the AI. Check your connection and try again.");
      }
    });
  }

  function byHand() {
    setError(null);
    const slides = splitScript(ideaText);
    const post = { format, slides: format === "video" ? tidyScenes(slides) : slides, caption: "", title: idea.title.slice(0, 100) };
    show(idea.campaignLink ? withLink(format, post, idea.campaignLink) : post);
  }

  const suited = written ? accounts.filter((a) => a.format === written.format).map((a) => a.id) : [];
  const handover = { campaignId: idea.campaignId, ideaId: idea.id, connectionIds: suited };

  return (
    <div className="space-y-6">
      <section className={ui.card} aria-labelledby="idea-heading">
        <h2 id="idea-heading" className={`${ui.h2} mb-2`}>The idea</h2>
        <p className="text-ink">{idea.title}</p>
        {idea.notes ? <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{idea.notes}</p> : null}

        <fieldset className="mt-5">
          <legend className={ui.label}>What to make</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {FORMATS.map((f) => {
              const mine = accounts.filter((a) => a.format === f.id);
              return (
                <label
                  key={f.id}
                  className={`flex cursor-pointer flex-col gap-1 rounded-xl border p-4 ${f.id === format ? "border-cyan" : "border-line-strong"}`}
                >
                  <span className="flex items-center gap-2 font-semibold text-ink">
                    <input type="radio" name="format" checked={f.id === format} onChange={() => setFormat(f.id)} />
                    {f.label} <span className="font-normal text-muted">for {f.where}</span>
                  </span>
                  <span className="text-sm text-body">{f.what}</span>
                  <span className="text-xs text-muted">
                    {mine.length
                      ? `Will be set to post to ${mine.map((a) => `${a.name} (${a.networkLabel})`).join(", ")}.`
                      : `You have no ${f.where} account connected yet. You can still make it and pick an account later.`}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="mt-4 flex flex-wrap items-end gap-4">
          {aiEnabled ? (
            <>
              <div>
                <label htmlFor="idea-tone" className={ui.label}>Tone</label>
                <select id="idea-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={ui.input}>
                  {TONES.map((t) => (
                    <option key={t} value={t}>{TONE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <button type="button" className={ui.primary} disabled={writing} onClick={withAi}>
                {writing ? "Writing the post…" : written ? "Write it again" : "Write the post with AI"}
              </button>
            </>
          ) : null}
          <button type="button" className={ui.secondary} disabled={writing} onClick={byHand}>
            Start from the idea&apos;s own words
          </button>
        </div>
        <p className="mt-3 text-xs text-muted">
          {aiEnabled
            ? "The AI writes the hook, the points and the closing ask, plus a caption and a title. You can change every word before anything is posted."
            : "The idea is split into one part per paragraph, in its own words."}
        </p>
        {written && written.format !== format ? (
          <p className="mt-3 text-sm text-body">You picked a different kind of post. Write it again to switch.</p>
        ) : null}
      </section>

      {error ? <p className={ui.error} role="alert">{error}</p> : null}

      {written?.format === "video" ? (
        <VideoMaker
          key={round}
          workspaceId={workspaceId}
          accountIds={accountIds}
          campaignIds={campaignIds}
          initial={{ scenes: written.slides, caption: written.caption, title: written.title, ...handover }}
        />
      ) : null}
      {written?.format === "carousel" ? (
        <CarouselMaker
          key={round}
          workspaceId={workspaceId}
          aiEnabled={aiEnabled}
          accountIds={accountIds}
          campaignIds={campaignIds}
          initial={{ script: ideaText, slides: written.slides, caption: written.caption, title: written.title, ...handover }}
        />
      ) : null}
    </div>
  );
}
