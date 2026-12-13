import { z } from "zod";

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
