"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { TONES, TONE_LABELS, type Tone } from "@/lib/ai/captions";
import {
  BODY_MAX,
  HEADING_MAX,
  MAX_SLIDES,
  SLIDE_HEIGHT,
  SLIDE_STYLES,
  SLIDE_WIDTH,
  hexColor,
  layoutSlide,
  slideStyle,
  splitScript,
  tidySlides,
  type Slide,
  type SlideFonts,
  type SlideLayout,
} from "@/lib/carousel";
import { composeDraftKey, parseComposeDraft, type ComposeDraft } from "@/lib/compose-draft";
import { createClient } from "@/lib/supabase/client";
import { scriptToSlides } from "./actions";

interface Look {
  styleId: string;
  /** The creator's own accent color, or "" for the style's. */
  accent: string;
  footer: string;
}

/** The app's own fonts, by the names the browser knows them under. */
function pageFonts(): SlideFonts {
  const root = getComputedStyle(document.documentElement);
  const family = (name: string) => root.getPropertyValue(name).trim();
  return {
    display: [family("--font-unbounded"), "system-ui", "sans-serif"].filter(Boolean).join(", "),
    sans: [family("--font-hanken"), "system-ui", "sans-serif"].filter(Boolean).join(", "),
  };
}

function paint(ctx: CanvasRenderingContext2D, layout: SlideLayout) {
  const [from, to] = layout.background;
  if (to) {
    const gradient = ctx.createLinearGradient(0, 0, SLIDE_WIDTH, SLIDE_HEIGHT);
    gradient.addColorStop(0, from);
    gradient.addColorStop(1, to);
    ctx.fillStyle = gradient;
  } else ctx.fillStyle = from;
  ctx.fillRect(0, 0, SLIDE_WIDTH, SLIDE_HEIGHT);
  ctx.fillStyle = layout.bar.color;
  ctx.fillRect(layout.bar.x, layout.bar.y, layout.bar.width, layout.bar.height);
  for (const op of layout.text) {
    ctx.font = op.font;
    ctx.fillStyle = op.color;
    ctx.textAlign = op.align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(op.text, op.x, op.y);
  }
}

/** Draws one slide on a canvas at full size, once the fonts it uses have loaded. */
async function drawSlide(canvas: HTMLCanvasElement, slide: Slide, index: number, total: number, look: Look): Promise<{ fits: boolean } | null> {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const fonts = pageFonts();
  // Without this the first drawing can come out in a fallback font.
  await Promise.all([document.fonts.load(`700 72px ${fonts.display}`), document.fonts.load(`400 44px ${fonts.sans}`)]).catch(() => undefined);
  const measure = (text: string, font: string) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
  const layout = layoutSlide(measure, slide, { index, total, style: slideStyle(look.styleId), accent: look.accent, footer: look.footer, fonts });
  paint(ctx, layout);
  return { fits: layout.fits };
}

function SlidePreview({ slide, index, total, look }: { slide: Slide; index: number; total: number; look: Look }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [tooLong, setTooLong] = useState(false);
  useEffect(() => {
    let current = true;
    if (ref.current) {
      void drawSlide(ref.current, slide, index, total, look).then((drawn) => {
        if (current) setTooLong(drawn !== null && !drawn.fits);
      });
    }
    return () => {
      current = false;
    };
  }, [slide, index, total, look]);
  return (
    <>
      <canvas
      ref={ref}
      width={SLIDE_WIDTH}
      height={SLIDE_HEIGHT}
      role="img"
      aria-label={`Slide ${index + 1} of ${total}: ${[slide.heading, slide.body].filter(Boolean).join(". ")}`}
      className="aspect-[4/5] w-full rounded-xl border border-line"
      />
      {tooLong ? (
        <p className={ui.error} role="alert">
          Too many words for one slide. Shorten it, or move some to a new slide.
        </p>
      ) : null}
    </>
  );
}

// JPEG, because Instagram takes no other picture format and every network takes this one.
function toJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
}

export function CarouselMaker({
  workspaceId,
  aiEnabled,
  accountIds,
  campaignIds,
}: {
  workspaceId: string;
  aiEnabled: boolean;
  accountIds: string[];
  campaignIds: string[];
}) {
  const [script, setScript] = useState("");
  const [tone, setTone] = useState<Tone>("friendly");
  const [count, setCount] = useState(0); // 0 lets the AI decide.
  const [slides, setSlides] = useState<Slide[]>([]);
  const [caption, setCaption] = useState("");
  const [look, setLook] = useState<Look>({ styleId: SLIDE_STYLES[0]!.id, accent: "", footer: "" });
  const [error, setError] = useState<string | null>(null);
  const [writing, startWriting] = useTransition();
  const [sending, setSending] = useState(false);

  function withAi() {
    setError(null);
    startWriting(async () => {
      try {
        const result = await scriptToSlides({ script, tone, slideCount: count || undefined });
        if (result.ok) {
          setSlides(result.slides);
          setCaption(result.caption);
        } else setError(result.error);
      } catch {
        setError("Couldn't reach the AI. Check your connection and try again.");
      }
    });
  }

  function byHand() {
    setError(null);
    const made = splitScript(script);
    if (made.length) setSlides(made);
    else setError("Paste your script first.");
  }

  function edit(index: number, change: Partial<Slide>) {
    setSlides((all) => all.map((s, i) => (i === index ? { ...s, ...change } : s)));
  }

  function move(index: number, by: -1 | 1) {
    setSlides((all) => {
      const next = [...all];
      const [slide] = next.splice(index, 1);
      if (slide) next.splice(index + by, 0, slide);
      return next;
    });
  }

  /** Makes a picture of every slide, uploads them and opens them in a new post. */
  async function sendToPost() {
    const ready = tidySlides(slides);
    if (!ready.length) return setError("Add some words to at least one slide.");
    setError(null);
    setSending(true);
    const supabase = createClient();
    const uploaded: ComposeDraft["uploads"] = [];
    try {
      const canvas = document.createElement("canvas");
      canvas.width = SLIDE_WIDTH;
      canvas.height = SLIDE_HEIGHT;
      for (const [i, slide] of ready.entries()) {
        const drawn = await drawSlide(canvas, slide, i, ready.length, look);
        const picture = drawn ? await toJpeg(canvas) : null;
        if (!picture) throw new Error("This browser couldn't make the slide pictures.");
        if (!drawn?.fits) throw new Error(`Slide ${i + 1} has too many words to fit. Shorten it, or move some to a new slide.`);
        const key = crypto.randomUUID();
        const path = `${workspaceId}/uploads/${key}.jpg`;
        const { error: uploadError } = await supabase.storage.from("post-media").upload(path, picture, { contentType: "image/jpeg", upsert: false });
        if (uploadError) throw new Error("Uploading the slides failed. Try again.");
        uploaded.push({
          key,
          name: `Slide ${i + 1}.jpg`,
          media: { path, kind: "image", mimeType: "image/jpeg", sizeBytes: picture.size, width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
        });
      }
      // The composer brings back an unsaved post kept in this browser, so the
      // slides are handed over by adding them to that post (or starting one).
      const storageKey = composeDraftKey(workspaceId);
      const kept = parseComposeDraft(window.localStorage.getItem(storageKey), { workspaceId, accountIds, campaignIds });
      const post: ComposeDraft = kept ?? {
        v: 1,
        caption: "",
        title: "",
        visibility: "public",
        connectionIds: accountIds.slice(0, 1),
        campaignId: "",
        mode: "now",
        at: "",
        uploads: [],
      };
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ ...post, caption: post.caption.trim() ? post.caption : caption, uploads: [...post.uploads, ...uploaded] } satisfies ComposeDraft),
      );
      // A full page load, not a client-side move: a Create page opened earlier is
      // kept by the browser with its old contents and would write those back
      // over the slides just handed to it.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the full load is the point, see above
      window.location.assign("/compose");
    } catch (cause) {
      // Don't leave pictures behind that no post will ever use.
      if (uploaded.length) await supabase.storage.from("post-media").remove(uploaded.map((u) => u.media.path));
      setError(cause instanceof Error ? cause.message : "Something went wrong making the slides. Try again.");
      setSending(false);
    }
  }

  const style = slideStyle(look.styleId);
  const accentValid = !look.accent || hexColor(look.accent) !== null;

  return (
    <div className="space-y-6">
      <section className={ui.card} aria-labelledby="script-heading">
        <h2 id="script-heading" className={`${ui.h2} mb-3`}>1. Your script</h2>
        <label htmlFor="script" className="sr-only">Script</label>
        <textarea
          id="script"
          value={script}
          onChange={(e) => setScript(e.target.value)}
          rows={8}
          maxLength={6000}
          className={ui.input}
          placeholder="Paste the script or notes you want turned into slides."
        />
        <div className="mt-4 flex flex-wrap items-end gap-4">
          {aiEnabled ? (
            <>
              <div>
                <label htmlFor="tone" className={ui.label}>Tone</label>
                <select id="tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={ui.input}>
                  {TONES.map((t) => (
                    <option key={t} value={t}>{TONE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="count" className={ui.label}>Slides</label>
                <select id="count" value={count} onChange={(e) => setCount(Number(e.target.value))} className={ui.input}>
                  <option value={0}>Let the AI decide</option>
                  {Array.from({ length: MAX_SLIDES - 2 }, (_, i) => i + 3).map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </div>
              <button type="button" className={ui.primary} disabled={writing || script.trim().length < 40} onClick={withAi}>
                {writing ? "Writing slides…" : slides.length ? "Write slides again" : "Write slides with AI"}
              </button>
            </>
          ) : null}
          <button type="button" className={ui.secondary} disabled={writing || !script.trim()} onClick={byHand}>
            Split it as written
          </button>
        </div>
        <p className="mt-3 text-xs text-muted">
          {aiEnabled
            ? "The AI shortens your script into a hook, one point per slide and a closing ask, and drafts a caption. “Split it as written” keeps your exact words: one slide per paragraph."
            : "One slide per paragraph, in your exact words."}
        </p>
      </section>

      {error ? <p className={ui.error} role="alert">{error}</p> : null}

      {slides.length ? (
        <>
          <section className={ui.card} aria-labelledby="look-heading">
            <h2 id="look-heading" className={`${ui.h2} mb-3`}>2. The look</h2>
            <div className="flex flex-wrap items-end gap-4">
              <fieldset>
                <legend className={ui.label}>Design</legend>
                <div className="flex flex-wrap gap-2">
                  {SLIDE_STYLES.map((s) => (
                    <label
                      key={s.id}
                      className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-semibold ${
                        s.id === look.styleId ? "border-cyan text-ink" : "border-line-strong text-body"
                      }`}
                    >
                      <input
                        type="radio"
                        name="style"
                        className="sr-only"
                        checked={s.id === look.styleId}
                        onChange={() => setLook((l) => ({ ...l, styleId: s.id }))}
                      />
                      <span
                        aria-hidden
                        className="size-5 rounded-full border border-line-strong"
                        style={{ background: s.background[1] ? `linear-gradient(135deg, ${s.background[0]}, ${s.background[1]})` : s.background[0] }}
                      />
                      {s.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <label htmlFor="accent" className={ui.label}>Accent color</label>
                <div className="flex items-center gap-2">
                  <input
                    id="accent"
                    type="color"
                    value={hexColor(look.accent) ?? style.accent}
                    onChange={(e) => setLook((l) => ({ ...l, accent: e.target.value }))}
                    className="h-11 w-14 cursor-pointer rounded-xl border border-line-strong bg-sunken"
                  />
                  {look.accent ? (
                    <button type="button" className="text-sm text-muted underline" onClick={() => setLook((l) => ({ ...l, accent: "" }))}>
                      Use the design&apos;s color
                    </button>
                  ) : null}
                </div>
                {accentValid ? null : <p className="mt-1 text-xs text-spectrum-red">That isn&apos;t a color.</p>}
              </div>
              <div className="min-w-56 flex-1">
                <label htmlFor="footer" className={ui.label}>Name or handle on every slide <span className="font-normal text-muted">(optional)</span></label>
                <input
                  id="footer"
                  value={look.footer}
                  onChange={(e) => setLook((l) => ({ ...l, footer: e.target.value }))}
                  maxLength={40}
                  className={ui.input}
                  placeholder="@yourname"
                />
              </div>
            </div>
          </section>

          <section aria-labelledby="slides-heading">
            <h2 id="slides-heading" className={`${ui.h2} mb-3`}>3. The slides</h2>
            <ol className="grid gap-4 sm:grid-cols-2">
              {slides.map((slide, i) => (
                <li key={i} className={`${ui.card} space-y-3`}>
                  <SlidePreview slide={slide} index={i} total={slides.length} look={look} />
                  <div>
                    <label htmlFor={`heading-${i}`} className={ui.label}>Slide {i + 1} heading</label>
                    <input
                      id={`heading-${i}`}
                      value={slide.heading}
                      onChange={(e) => edit(i, { heading: e.target.value })}
                      maxLength={HEADING_MAX}
                      className={ui.input}
                    />
                  </div>
                  <div>
                    <label htmlFor={`body-${i}`} className={ui.label}>Slide {i + 1} text</label>
                    <textarea
                      id={`body-${i}`}
                      value={slide.body}
                      onChange={(e) => edit(i, { body: e.target.value })}
                      rows={3}
                      maxLength={BODY_MAX}
                      className={ui.input}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3 text-sm">
                    <button type="button" className="text-muted underline disabled:opacity-40" disabled={i === 0} onClick={() => move(i, -1)}>
                      Move earlier
                    </button>
                    <button type="button" className="text-muted underline disabled:opacity-40" disabled={i === slides.length - 1} onClick={() => move(i, 1)}>
                      Move later
                    </button>
                    <button type="button" className="text-spectrum-red underline" onClick={() => setSlides((all) => all.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className={`${ui.secondary} mt-4`}
              disabled={slides.length >= MAX_SLIDES}
              onClick={() => setSlides((all) => [...all, { heading: "", body: "" }])}
            >
              Add a slide
            </button>
            {slides.length >= MAX_SLIDES ? <p className="mt-2 text-xs text-muted">A carousel can have up to {MAX_SLIDES} slides.</p> : null}
          </section>

          <section className={ui.card} aria-labelledby="send-heading">
            <h2 id="send-heading" className={`${ui.h2} mb-3`}>4. Post it</h2>
            <label htmlFor="carousel-caption" className={ui.label}>Caption <span className="font-normal text-muted">(you can change it on the next page)</span></label>
            <textarea
              id="carousel-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={4}
              maxLength={2200}
              className={ui.input}
            />
            <button type="button" className={`${ui.primary} mt-4`} disabled={sending || writing} onClick={() => void sendToPost()}>
              {sending ? "Making the slides…" : "Use these slides in a post"}
            </button>
            <p className="mt-3 text-xs text-muted">
              The slides are saved as pictures and opened on the Create page, where you pick accounts and when to post. If you have an unsaved post there, the slides are added to it.
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}
