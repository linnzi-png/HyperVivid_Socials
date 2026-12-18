import { z } from "zod";

/**
 * A TikTok track picked for a video post, and the list it is picked from.
 * Shared by the browser and the server; reading the list from TikTok is in tiktok-music.ts.
 */

/** A clip's id is a long number sent as text. TikTok sends "-1" when it has no such clip. */
export const CLIP_ID = /^[0-9]{1,32}$/;

export const TRACK_PERIODS = ["1DAY", "7DAY", "30DAY"] as const;
export type TrackPeriod = (typeof TRACK_PERIODS)[number];
export const TRACK_PERIOD_LABELS: Record<TrackPeriod, string> = { "1DAY": "Today", "7DAY": "This week", "30DAY": "This month" };

/** What a post keeps about its sound. */
export const tiktokSoundSchema = z.object({
  id: z.string().regex(CLIP_ID),
  name: z.string().trim().min(1).max(200),
  artist: z.string().trim().max(200),
});
export type TikTokSound = z.infer<typeof tiktokSoundSchema>;

export interface TikTokTrack extends TikTokSound {
  /** Where the part that goes on the video can be heard. */
  previewUrl: string;
  /** How long that part is, in seconds, when TikTok says. */
  seconds: number | null;
  coverUrl: string | null;
  rank: number;
}

export type TrackListResult = { ok: true; tracks: TikTokTrack[] } | { ok: false; reason: "not_set_up" | "not_allowed" | "busy" | "failed" };

