/**
 * Background music for idea videos, written here as notes and played by the
 * browser's own synthesizer. Nothing is recorded or licensed from anyone, so
 * a video made with it can be posted anywhere, including for business.
 */

export const MUSIC_MOODS = ["calm", "upbeat", "none"] as const;
export type MusicMood = (typeof MUSIC_MOODS)[number];
export const MUSIC_LABELS: Record<MusicMood, string> = { calm: "Calm", upbeat: "Upbeat", none: "No music" };

export interface Note {
  /** Seconds from the start. */
  start: number;
  seconds: number;
  /** Pitch in hertz. A kick drum falls from this pitch. */
  hz: number;
  voice: "pad" | "pluck" | "bass" | "kick";
  /** Loudness from 0 to 1, before the master volume. */
  level: number;
}

const hz = (semitonesFromA4: number) => Math.round(440 * 2 ** (semitonesFromA4 / 12) * 100) / 100;
// C major, the four chords of countless songs: C, G, A minor, F. Semitones from A4.
const CHORDS: readonly (readonly number[])[] = [
  [-9, -5, -2], // C4 E4 G4
  [-14, -10, -7], // G3 B3 D4
  [-12, -9, -5], // A3 C4 E4
  [-16, -12, -9], // F3 A3 C4
];

const TEMPO = { calm: 72, upbeat: 108 } as const;
export const MUSIC_FADE_SECONDS = 1.5;

/** Every note of a piece that lasts the given time. A chord lasts one bar of four beats. */
export function musicNotes(mood: MusicMood, seconds: number): Note[] {
  if (mood === "none" || seconds <= 0) return [];
  const beat = 60 / TEMPO[mood];
  const bar = beat * 4;
  const notes: Note[] = [];
  for (let b = 0; b * bar < seconds; b++) {
    const chord = CHORDS[b % CHORDS.length]!;
    const start = b * bar;
    for (const tone of chord) notes.push({ start, seconds: bar, hz: hz(tone), voice: "pad", level: mood === "calm" ? 0.16 : 0.09 });
    notes.push({ start, seconds: bar, hz: hz(chord[0]! - 12), voice: "bass", level: 0.2 });
    if (mood === "calm") {
      // One soft high note on the third beat.
      notes.push({ start: start + beat * 2, seconds: beat * 2, hz: hz(chord[2]! + 12), voice: "pluck", level: 0.08 });
      continue;
    }
    for (let step = 0; step < 8; step++) {
      // Eighth notes up and down the chord.
      const tone = chord[[0, 1, 2, 1][step % 4]!]! + 12;
      notes.push({ start: start + step * (beat / 2), seconds: beat / 2, hz: hz(tone), voice: "pluck", level: 0.11 });
    }
    for (let k = 0; k < 4; k++) notes.push({ start: start + k * beat, seconds: 0.22, hz: 120, voice: "kick", level: 0.5 });
  }
  return notes.filter((n) => n.start < seconds);
}

/** Plays the notes into a sound the browser can add to a video or play aloud. Browser only. */
export async function renderMusic(mood: MusicMood, seconds: number): Promise<AudioBuffer | null> {
  const notes = musicNotes(mood, seconds);
  if (!notes.length || typeof OfflineAudioContext === "undefined") return null;
  const rate = 48_000;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.9, 0);
  master.gain.setValueAtTime(0.9, Math.max(0, seconds - MUSIC_FADE_SECONDS));
  master.gain.linearRampToValueAtTime(0, seconds);
  const soften = ctx.createBiquadFilter();
  soften.type = "lowpass";
  soften.frequency.value = mood === "calm" ? 1800 : 3200;
  soften.connect(master).connect(ctx.destination);

  for (const note of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const end = Math.min(seconds, note.start + note.seconds);
    osc.type = note.voice === "pad" ? "triangle" : "sine";
    osc.frequency.setValueAtTime(note.hz, note.start);
    gain.gain.setValueAtTime(0, note.start);
    if (note.voice === "kick") {
      osc.frequency.exponentialRampToValueAtTime(45, note.start + 0.12);
      gain.gain.linearRampToValueAtTime(note.level, note.start + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, end);
    } else if (note.voice === "pluck") {
      gain.gain.linearRampToValueAtTime(note.level, note.start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, end);
    } else {
      // Pads and bass swell in and out so chords melt into each other.
      const swell = Math.min(0.5, note.seconds / 3);
      gain.gain.linearRampToValueAtTime(note.level, note.start + swell);
      gain.gain.setValueAtTime(note.level, Math.max(note.start + swell, end - swell));
      gain.gain.linearRampToValueAtTime(0, end);
    }
    osc.connect(gain).connect(soften);
    osc.start(note.start);
    osc.stop(end + 0.05);
  }
  return ctx.startRendering();
}
