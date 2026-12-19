"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ui } from "@/components/app/ui";
import { hexColor, type Slide } from "@/lib/carousel";
import type { ComposeDraft } from "@/lib/compose-draft";
import { handToComposer } from "@/lib/compose-handover";
import { loadFonts, pageFonts } from "@/lib/slide-canvas";
import { createClient } from "@/lib/supabase/client";
import {
  MAX_SCENES,
  SCENE_BODY_MAX,
  SCENE_HEADING_MAX,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
  VIDEO_STYLES,
  layoutScene,
  plainText,
  videoStyle,
  sceneTimes,
  tidyScenes,
  videoSeconds,
  type SceneLayout,
} from "@/lib/video";
import { sceneIcons } from "@/lib/video-graphics";
import { MUSIC_LABELS, MUSIC_MOODS, renderMusic, type MusicMood } from "@/lib/video-music";
import type { TikTokSound } from "@/lib/tiktok-sound";
import { TikTokSoundPicker } from "./tiktok-sound-picker";
import { MusicNotSupported, VideoNotSupported, encodeVideo, paintFrame } from "./video-render";

const MAX_FILE_BYTES = 50 * 1024 * 1024; // The same upload cap the Create page has.

interface Look {
  styleId: string;
  /** The creator's own accent color, or "" for the design's. */
  accent: string;
  footer: string;
  /** Icons, floating shapes, counting numbers and the sweep between scenes. */
  graphics: boolean;
}

export interface VideoStart {
  scenes: Slide[];
  caption: string;
  title: string;
  campaignId?: string;
  ideaId?: string;
  /** The accounts a video suits, picked for the new post. */
  connectionIds?: string[];
}

/** Works out where every scene's words go, once the fonts they are measured in have loaded. */
async function layoutAll(scenes: readonly Slide[], look: Look): Promise<SceneLayout[]> {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return [];
  const fonts = pageFonts();
  await loadFonts(fonts);
  const measure = (text: string, font: string) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
  const style = videoStyle(look.styleId);
  const icons = look.graphics ? sceneIcons(scenes) : [];
  return scenes.map((scene, index) =>
    layoutScene(measure, scene, { index, total: scenes.length, style, accent: look.accent, footer: look.footer, fonts, icon: icons[index] }),
  );
}

export function VideoMaker({
  workspaceId,
  accountIds,
  campaignIds,
  initial,
}: {
  workspaceId: string;
  accountIds: string[];
  campaignIds: string[];
  initial: VideoStart;
}) {
  const [scenes, setScenes] = useState<Slide[]>(initial.scenes);
  const [caption, setCaption] = useState(initial.caption);
  const [title, setTitle] = useState(initial.title);
  const [look, setLook] = useState<Look>({ styleId: VIDEO_STYLES[0]!.id, accent: "", footer: "", graphics: true });
  const [mood, setMood] = useState<MusicMood>("none");
  const [sound, setSound] = useState<TikTokSound | null>(null);
  const [layouts, setLayouts] = useState<SceneLayout[]>([]);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const ready = useMemo(() => tidyScenes(scenes), [scenes]);
  const times = useMemo(() => sceneTimes(ready), [ready]);
  const seconds = videoSeconds(times);
  const tooLong = layouts.findIndex((l) => !l.fits);

  useEffect(() => {
    let current = true;
    void layoutAll(ready, look).then((made) => {
      if (current) setLayouts(made);
    });
    return () => {
      current = false;
    };
  }, [ready, look]);

  // The preview: a still of the hook when stopped, the whole video once when played.
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || layouts.length !== times.length) return;
    if (!playing) {
      // A moment in, so the hook's words have arrived.
      paintFrame(ctx, layouts, times, Math.min(1.6, seconds));
      return;
    }
    let frame = 0;
    const began = performance.now();
    const tick = (now: number) => {
      const at = (now - began) / 1000;
      if (at >= seconds) return setPlaying(false);
      paintFrame(ctx, layouts, times, at);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, layouts, times, seconds]);

  // The music plays with the preview and stops with it.
  useEffect(() => {
    if (!playing || mood === "none") return;
    let stopped = false;
    const ctx = new AudioContext();
    void renderMusic(mood, seconds).then((music) => {
      if (stopped || !music) return;
      const source = ctx.createBufferSource();
      source.buffer = music;
      source.connect(ctx.destination);
      source.start();
    });
    return () => {
      stopped = true;
      void ctx.close();
    };
  }, [playing, mood, seconds]);

  function edit(index: number, change: Partial<Slide>) {
    setPlaying(false);
    setScenes((all) => all.map((s, i) => (i === index ? { ...s, ...change } : s)));
  }

  function move(index: number, by: -1 | 1) {
    setPlaying(false);
    setScenes((all) => {
      const next = [...all];
      const [scene] = next.splice(index, 1);
      if (scene) next.splice(index + by, 0, scene);
      return next;
    });
  }

  /** Makes the video file, uploads it and opens it in a new post. */
  async function sendToPost() {
    if (!ready.length) return setError("Add some words to at least one scene.");
    if (tooLong !== -1) return setError(`Scene ${tooLong + 1} has too many words, or a word too long, to fit on screen. Shorten it, or move some to a new scene.`);
    setError(null);
    setPlaying(false);
    setProgress(0);
    const supabase = createClient();
    let path: string | null = null;
    try {
      // Laid out again here, so the file never comes from a layout that is a keystroke behind.
      const fresh = await layoutAll(ready, look);
      const music = await renderMusic(mood, seconds).catch(() => null);
      // Never hand over a silent video when music was picked.
      if (mood !== "none" && !music) throw new MusicNotSupported();
      const { file } = await encodeVideo({ layouts: fresh, times, seconds, music, onProgress: (f) => setProgress(f * 0.9) });
      if (file.size > MAX_FILE_BYTES) throw new Error("The video came out larger than 50 MB. Remove a scene or two and try again.");
      const key = crypto.randomUUID();
      path = `${workspaceId}/uploads/${key}.mp4`;
      const { error: uploadError } = await supabase.storage.from("post-media").upload(path, file, { contentType: "video/mp4", upsert: false });
      if (uploadError) {
        path = null;
        throw new Error("Uploading the video failed. Try again.");
      }
      setProgress(1);
      const upload: ComposeDraft["uploads"][number] = {
        key,
        name: "Video.mp4",
        media: { path, kind: "video", mimeType: "video/mp4", sizeBytes: file.size, width: VIDEO_WIDTH, height: VIDEO_HEIGHT, durationSeconds: seconds },
      };
      handToComposer(workspaceId, { accountIds, campaignIds }, {
        caption,
        title,
        uploads: [upload],
        campaignId: initial.campaignId,
        ideaId: initial.ideaId,
        tiktokSound: sound ?? undefined,
        connectionIds: initial.connectionIds,
      });
    } catch (cause) {
      // Don't leave a video behind that no post will ever use.
      if (path) await supabase.storage.from("post-media").remove([path]);
      setError(
        cause instanceof VideoNotSupported
          ? "This browser can't make video files. Open Amplivid in a current version of Chrome, Edge or Safari and try again."
          : cause instanceof MusicNotSupported
            ? "This browser can't add the music to the video. Set Music to \u201cNo music\u201d and make it again, or open Amplivid in a current version of Chrome."
            : cause instanceof Error && cause.message
              ? cause.message
              : "Something went wrong making the video. Try again.",
      );
      setProgress(null);
    }
  }

  const style = videoStyle(look.styleId);
  const making = progress !== null;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <section className={`${ui.card} self-start lg:sticky lg:top-6`} aria-labelledby="preview-heading">
        <h2 id="preview-heading" className={`${ui.h2} mb-3`}>Preview</h2>
        <canvas
          ref={canvasRef}
          width={VIDEO_WIDTH}
          height={VIDEO_HEIGHT}
          role="img"
          aria-label={`Video preview: ${ready.map((s) => [plainText(s.heading), plainText(s.body)].filter(Boolean).join(". ")).join(" Then: ")}`}
          className="aspect-[9/16] w-full rounded-xl border border-line"
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <button type="button" className={ui.secondary} disabled={making || !ready.length} onClick={() => setPlaying((p) => !p)}>
            {playing ? "Stop" : "Play"}
          </button>
          <p className="text-sm text-muted">{ready.length} scenes, about {Math.round(seconds)} seconds</p>
        </div>
      </section>

      <div className="space-y-6">
        <section className={ui.card} aria-labelledby="video-look-heading">
          <h2 id="video-look-heading" className={`${ui.h2} mb-3`}>The look and sound</h2>
          <div className="flex flex-wrap items-end gap-4">
            <fieldset>
              <legend className={ui.label}>Design</legend>
              <div className="flex flex-wrap gap-2">
                {VIDEO_STYLES.map((s) => (
                  <label
                    key={s.id}
                    className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-semibold ${
                      s.id === look.styleId ? "border-cyan text-ink" : "border-line-strong text-body"
                    }`}
                  >
                    <input
                      type="radio"
                      name="video-style"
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
              <label htmlFor="video-accent" className={ui.label}>Your brand color</label>
              <div className="flex items-center gap-2">
                <input
                  id="video-accent"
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
            </div>
            <div>
              <label htmlFor="video-music" className={ui.label}>Music</label>
              <select
                id="video-music"
                value={mood}
                onChange={(e) => {
                  setPlaying(false);
                  setMood(e.target.value as MusicMood);
                }}
                className={ui.input}
              >
                {MUSIC_MOODS.map((m) => (
                  <option key={m} value={m}>{MUSIC_LABELS[m]}</option>
                ))}
              </select>
            </div>
            <div className="min-w-56 flex-1">
              <label htmlFor="video-footer" className={ui.label}>Name or handle on every scene <span className="font-normal text-muted">(optional)</span></label>
              <input
                id="video-footer"
                value={look.footer}
                onChange={(e) => setLook((l) => ({ ...l, footer: e.target.value }))}
                maxLength={40}
                className={ui.input}
                placeholder="@yourname"
              />
            </div>
          </div>
          <label className="mt-4 flex items-start gap-2 text-sm text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={look.graphics}
              onChange={(e) => setLook((l) => ({ ...l, graphics: e.target.checked }))}
            />
            <span>
              Animated graphics
              <span className="block text-xs text-muted">
                An icon picked from each scene&apos;s words, floating shapes, a highlight under your starred words, numbers that count up and a sweep of color between scenes.
              </span>
            </span>
          </label>
          <p className="mt-3 text-xs text-muted">
            Videos start with no music. Calm and Upbeat are simple built-in music made by Amplivid, so they are safe to post anywhere. Press Play to hear one before you use it.
          </p>
          {sound && mood !== "none" ? (
            <p className="mt-2 text-xs text-muted">
              You picked a TikTok sound as well. On TikTok both may play at once, so set Music to &ldquo;No music&rdquo; unless you want that.
            </p>
          ) : null}
        </section>

        <TikTokSoundPicker sound={sound} onPick={setSound} />

        <section aria-labelledby="scenes-heading">
          <h2 id="scenes-heading" className={`${ui.h2} mb-1`}>The scenes</h2>
          <p className="mb-3 text-sm text-muted">Put *stars* around the words in a heading that should stand out in your brand color.</p>
          <ol className="space-y-4">
            {scenes.map((scene, i) => (
              <li key={i} className={`${ui.card} space-y-3`}>
                <div>
                  <label htmlFor={`scene-heading-${i}`} className={ui.label}>Scene {i + 1} heading</label>
                  <input
                    id={`scene-heading-${i}`}
                    value={scene.heading}
                    onChange={(e) => edit(i, { heading: e.target.value })}
                    maxLength={SCENE_HEADING_MAX}
                    className={ui.input}
                  />
                </div>
                <div>
                  <label htmlFor={`scene-body-${i}`} className={ui.label}>Scene {i + 1} text</label>
                  <textarea
                    id={`scene-body-${i}`}
                    value={scene.body}
                    onChange={(e) => edit(i, { body: e.target.value })}
                    rows={2}
                    maxLength={SCENE_BODY_MAX}
                    className={ui.input}
                  />
                </div>
                {tooLong === i ? (
                  <p className={ui.error} role="alert">Too many words for one screen. Shorten it, or move some to a new scene.</p>
                ) : null}
                <div className="flex flex-wrap gap-3 text-sm">
                  <button type="button" className="text-muted underline disabled:opacity-40" disabled={i === 0} onClick={() => move(i, -1)}>
                    Move earlier
                  </button>
                  <button type="button" className="text-muted underline disabled:opacity-40" disabled={i === scenes.length - 1} onClick={() => move(i, 1)}>
                    Move later
                  </button>
                  <button
                    type="button"
                    className="text-spectrum-red underline"
                    onClick={() => {
                      setPlaying(false);
                      setScenes((all) => all.filter((_, j) => j !== i));
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {scenes.length < MAX_SCENES ? (
            <button type="button" className={`${ui.secondary} mt-4`} onClick={() => setScenes((all) => [...all, { heading: "", body: "" }])}>
              Add a scene
            </button>
          ) : (
            <p className="mt-2 text-xs text-muted">A video can have up to {MAX_SCENES} scenes.</p>
          )}
        </section>

        <section className={ui.card} aria-labelledby="video-send-heading">
          <h2 id="video-send-heading" className={`${ui.h2} mb-3`}>Post it</h2>
          <label htmlFor="video-title" className={ui.label}>Title <span className="font-normal text-muted">(YouTube)</span></label>
          <input id="video-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} className={`${ui.input} mb-4`} />
          <label htmlFor="video-caption" className={ui.label}>Caption <span className="font-normal text-muted">(you can change it on the next page)</span></label>
          <textarea id="video-caption" value={caption} onChange={(e) => setCaption(e.target.value)} rows={4} maxLength={2200} className={ui.input} />
          {error ? <p className={`${ui.error} mt-4`} role="alert">{error}</p> : null}
          <button type="button" className={`${ui.primary} mt-4`} disabled={making || !ready.length} onClick={() => void sendToPost()}>
            {making ? `Making the video… ${Math.round((progress ?? 0) * 100)}%` : "Make the video and use it in a post"}
          </button>
          <p className="mt-3 text-xs text-muted">
            The video is made in your browser, saved as an MP4 and opened on the Create page, where you pick accounts and when to post. Keep this tab open while it is made.
          </p>
        </section>
      </div>
    </div>
  );
}
