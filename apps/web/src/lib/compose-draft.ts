import { z } from "zod";
import { tiktokSoundSchema, type TikTokSound } from "./tiktok-sound";

/**
 * A new post the creator hasn't saved yet. The composer keeps it in the
 * browser so a reload, a closed tab or a trip to another page doesn't lose it.
 */
const mediaSchema = z.object({
  path: z.string().min(1),
  kind: z.enum(["image", "video"]),
  mimeType: z.string().min(1),
  sizeBytes: z.number().nonnegative(),
  width: z.number().optional(),
  height: z.number().optional(),
  durationSeconds: z.number().optional(),
});

const draftSchema = z.object({
  v: z.literal(1),
  caption: z.string(),
  title: z.string(),
  visibility: z.enum(["public", "private"]),
  connectionIds: z.array(z.string()),
  campaignId: z.string(),
  mode: z.enum(["now", "schedule", "queue", "draft"]),
  /** The "schedule for" field, as the browser's local date and time. */
  at: z.string(),
  uploads: z.array(z.object({ key: z.string().min(1), name: z.string(), media: mediaSchema })),
  /** The content idea this post was made from, so saving the post marks the idea as used. */
  ideaId: z.uuid().optional(),
  /** A TikTok track picked for the video. TikTok adds it when the post goes out. */
  tiktokSound: tiktokSoundSchema.optional(),
});

export type ComposeDraft = z.infer<typeof draftSchema>;

export function composeDraftKey(workspaceId: string): string {
  return `amplivid:compose-draft:${workspaceId}`;
}

/** Nothing worth keeping: no words, no title and no files. */
export function isEmptyDraft(draft: Pick<ComposeDraft, "caption" | "title" | "uploads">): boolean {
  return !draft.caption.trim() && !draft.title.trim() && draft.uploads.length === 0;
}

/**
 * Reads a kept draft. Returns null when there is none, it is empty or it
 * can't be read. Accounts and campaigns that no longer exist are dropped, and
 * so are files that belong to another workspace.
 */
export function parseComposeDraft(
  raw: string | null | undefined,
  known: { workspaceId: string; accountIds: string[]; campaignIds: string[] },
): ComposeDraft | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = draftSchema.safeParse(json);
  if (!parsed.success) return null;
  const draft: ComposeDraft = {
    ...parsed.data,
    connectionIds: parsed.data.connectionIds.filter((id) => known.accountIds.includes(id)),
    campaignId: known.campaignIds.includes(parsed.data.campaignId) ? parsed.data.campaignId : "",
    uploads: parsed.data.uploads.filter((u) => u.media.path.startsWith(`${known.workspaceId}/uploads/`)),
  };
  return isEmptyDraft(draft) ? null : draft;
}

/** Something another page made for a post: slides or a video, with the words that go with them. */
export interface Handover {
  caption: string;
  title?: string;
  uploads: ComposeDraft["uploads"];
  campaignId?: string;
  ideaId?: string;
  /** A TikTok track picked for the video handed over. */
  tiktokSound?: TikTokSound;
  /** The accounts the post suits, possibly none. Used only when a new post is started. Left out, the first account is picked. */
  connectionIds?: string[];
}

/**
 * Hands work over to the composer by adding it to the unsaved post kept in
 * the browser, or by starting one. Words the creator already wrote, and the
 * accounts and campaign they already picked, are never replaced.
 */
export function addToDraft(kept: ComposeDraft | null, add: Handover, fallbackAccountIds: readonly string[]): ComposeDraft {
  if (!kept) {
    return {
      v: 1,
      caption: add.caption,
      title: add.title ?? "",
      visibility: "public",
      // An empty list is a choice too: no connected account suits what was made, so none is picked.
      connectionIds: add.connectionIds ?? fallbackAccountIds.slice(0, 1),
      campaignId: add.campaignId ?? "",
      mode: "now",
      at: "",
      uploads: add.uploads,
      ideaId: add.ideaId,
      tiktokSound: add.tiktokSound,
    };
  }
  return {
    ...kept,
    caption: kept.caption.trim() ? kept.caption : add.caption,
    title: kept.title.trim() ? kept.title : (add.title ?? ""),
    campaignId: kept.campaignId || add.campaignId || "",
    ideaId: kept.ideaId ?? add.ideaId,
    // The sound belongs to the video it was picked for. A post that already has files keeps what it had.
    tiktokSound: kept.uploads.length ? kept.tiktokSound : add.tiktokSound,
    uploads: [...kept.uploads, ...add.uploads],
  };
}
