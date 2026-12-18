"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { TRACK_PERIODS, TRACK_PERIOD_LABELS, type TikTokSound, type TikTokTrack, type TrackPeriod } from "@/lib/tiktok-sound";
import { trendingTracks } from "./actions";

/**
 * Picks a trending TikTok track for the video. The track is not mixed into
 * the file: TikTok adds it when the post goes out, so it only plays there.
 */
export function TikTokSoundPicker({ sound, onPick }: { sound: TikTokSound | null; onPick: (sound: TikTokSound | null) => void }) {
  const [period, setPeriod] = useState<TrackPeriod>("7DAY");
  const [tracks, setTracks] = useState<TikTokTrack[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, load] = useTransition();
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  // Leaving the page stops whatever is playing.
  useEffect(() => () => audio.current?.pause(), []);

  function stop() {
    audio.current?.pause();
    audio.current = null;
    setPlayingId(null);
  }

  function show(next: TrackPeriod) {
    stop();
    setPeriod(next);
    setError(null);
    load(async () => {
      const result = await trendingTracks(next);
      if (result.ok) setTracks(result.tracks);
      else {
        setTracks(null);
        setError(result.error);
      }
    });
  }

  function listen(track: TikTokTrack) {
    if (playingId === track.id) return stop();
    stop();
    const player = new Audio(track.previewUrl);
    player.onended = () => setPlayingId((id) => (id === track.id ? null : id));
    audio.current = player;
    setPlayingId(track.id);
    player.play().catch(() => {
      setPlayingId(null);
      setError("That track wouldn't play. Try another one.");
    });
  }

  return (
    <section className={ui.card} aria-labelledby="tiktok-sound-heading">
      <h2 id="tiktok-sound-heading" className={`${ui.h2} mb-1`}>TikTok sound</h2>
      <p className="mb-3 text-sm text-muted">
        Pick a track that is trending on TikTok. TikTok adds it to the video when the post goes out there, so you won&apos;t hear it in the preview, and
        YouTube gets the video without it. The tracks are the ones TikTok clears for business use, so not every viral sound is here.
      </p>

      {sound ? (
        <p className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2 text-sm">
          <span>
            <span className="font-semibold text-ink">Picked:</span> {sound.name}
            {sound.artist ? ` by ${sound.artist}` : ""}
          </span>
          <button type="button" className="text-muted underline" onClick={() => onPick(null)}>Remove sound</button>
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="tiktok-period" className={ui.label}>Trending</label>
          <select
            id="tiktok-period"
            value={period}
            onChange={(e) => (tracks ? show(e.target.value as TrackPeriod) : setPeriod(e.target.value as TrackPeriod))}
            className={ui.input}
          >
            {TRACK_PERIODS.map((p) => (
              <option key={p} value={p}>{TRACK_PERIOD_LABELS[p]}</option>
            ))}
          </select>
        </div>
        {tracks ? null : (
          <button type="button" className={ui.secondary} disabled={loading} onClick={() => show(period)}>
            {loading ? "Getting tracks…" : "Show trending tracks"}
          </button>
        )}
        {tracks && loading ? <p className="text-sm text-muted" role="status">Getting tracks…</p> : null}
      </div>

      {error ? <p className={`${ui.error} mt-3`} role="alert">{error}</p> : null}

      {tracks ? (
        <ol className="mt-4 max-h-96 space-y-2 overflow-y-auto pr-1" aria-label="Trending TikTok tracks">
          {tracks.map((track, i) => {
            const chosen = sound?.id === track.id;
            return (
              <li
                key={track.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm ${chosen ? "border-cyan" : "border-line"}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">{i + 1}. {track.name}</span>
                  <span className="block truncate text-muted">
                    {track.artist || "Unknown artist"}
                    {track.seconds ? ` · ${Math.round(track.seconds)} seconds` : ""}
                  </span>
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    className={ui.secondary}
                    aria-label={`${playingId === track.id ? "Stop" : "Listen to"} ${track.name}`}
                    onClick={() => listen(track)}
                  >
                    {playingId === track.id ? "Stop" : "Listen"}
                  </button>
                  <button
                    type="button"
                    className={ui.secondary}
                    aria-pressed={chosen}
                    aria-label={`${chosen ? "Picked:" : "Use"} ${track.name}`}
                    onClick={() => onPick(chosen ? null : { id: track.id, name: track.name, artist: track.artist })}
                  >
                    {chosen ? "Picked" : "Use"}
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
