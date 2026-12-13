"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { NETWORK_LABELS, type SocialNetwork } from "@hypervivid/core";
import { CAPABILITIES, characterCount, validatePost } from "@hypervivid/publishers";
import { ui } from "@/components/app/ui";
import { createClient } from "@/lib/supabase/client";
import { formatForNetwork, inferFormat } from "@/lib/publishing/format";
import { createPost, updatePost, type PostInput } from "../posts/actions";
import { queueAccountIds as loadQueueAccountIds } from "../queue/actions";
import { AiWriter } from "./ai-writer";

const MAX_FILE_BYTES = 50 * 1024 * 1024; // Supabase Free plan upload cap.

interface Account {
  id: string;
  network: SocialNetwork;
  name: string;
  ready: boolean;
}

interface Upload {
  key: string;
  name: string;
  state: "uploading" | "done" | "error";
  error?: string;
  media?: PostInput["media"][number];
  /** Already attached to the saved post: its file is only deleted once the edit is saved. */
  saved?: boolean;
}

function readMediaInfo(file: File): Promise<{ width?: number; height?: number; durationSeconds?: number }> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const done = (info: { width?: number; height?: number; durationSeconds?: number }) => {
      URL.revokeObjectURL(url);
      resolve(info);
    };
    if (file.type.startsWith("video/")) {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.onloadedmetadata = () =>
        done({ width: video.videoWidth || undefined, height: video.videoHeight || undefined, durationSeconds: video.duration || undefined });
      video.onerror = () => done({});
      video.src = url;
    } else {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => done({});
      img.src = url;
    }
  });
}

function localDateTimeValue(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

/** A saved post opened for editing. */
export interface ComposerInitial {
  postId: string;
  /** When the post last changed, as loaded. The save is refused if it has changed since. */
  updatedAt: string;
  caption: string;
  title: string;
  visibility: "public" | "private";
  connectionIds: string[];
  /** ISO time the post is scheduled for, or null for a draft. */
  publishAt: string | null;
  media: (PostInput["media"][number] & { name: string })[];
  campaignId: string | null;
}

/** What a new post starts from when it is opened from the planner: an idea, a campaign or a day on the calendar. */
export interface ComposerStart {
  caption?: string;
  campaignId?: string;
  ideaId?: string;
  /** YYYY-MM-DD in the creator's own time zone. */
  date?: string;
}

/** Nine in the morning on the given day, unless that has already passed. */
function startTime(date: string | undefined): Date {
  const soon = new Date(Date.now() + 60 * 60_000);
  if (!date) return soon;
  const morning = new Date(`${date}T09:00`);
  return Number.isNaN(morning.getTime()) || morning < soon ? soon : morning;
}

export function Composer({
  workspaceId,
  accounts,
  initial,
  start: startFrom,
  campaigns = [],
  aiEnabled = false,
  queueAccountIds: queueAccountIdsAtLoad = [],
}: {
  workspaceId: string;
  accounts: Account[];
  initial?: ComposerInitial;
  start?: ComposerStart;
  /** Campaigns the post can be filed under. */
  campaigns?: { id: string; name: string }[];
  /** Whether AI writing is set up on this deployment. */
  aiEnabled?: boolean;
  /** Accounts that have weekly posting times, so a post to them can be added to the queue. */
  queueAccountIds?: string[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>(
    initial ? initial.connectionIds : accounts.filter((a) => a.ready).slice(0, 1).map((a) => a.id),
  );
  const [caption, setCaption] = useState(initial?.caption ?? startFrom?.caption ?? "");
  const [campaignId, setCampaignId] = useState(initial?.campaignId ?? startFrom?.campaignId ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [visibility, setVisibility] = useState<"public" | "private">(initial?.visibility ?? "public");
  const [mode, setMode] = useState<"now" | "schedule" | "queue" | "draft">(
    initial ? (initial.publishAt ? "schedule" : "draft") : startFrom?.date ? "schedule" : "now",
  );
  const [at, setAt] = useState(() => localDateTimeValue(initial?.publishAt ? new Date(initial.publishAt) : startTime(startFrom?.date)));
  const [uploads, setUploads] = useState<Upload[]>(() =>
    (initial?.media ?? []).map(({ name, ...media }) => ({ key: media.path, name, state: "done" as const, media, saved: true })),
  );
  const [error, setError] = useState<{ message: string; issues?: string[] } | null>(null);
  const [pending, start] = useTransition();
  const [queueAccountIds, setQueueAccountIds] = useState(queueAccountIdsAtLoad);

  // The browser can show a kept copy of this page (Back, or returning from the
  // Queue page), so the posting times it loaded with may be out of date. Ask
  // again whenever "Add to queue" is on screen.
  useEffect(() => {
    if (mode !== "queue") return;
    let stale = false;
    const load = () => {
      loadQueueAccountIds().then(
        (ids) => {
          if (!stale) setQueueAccountIds(ids);
        },
        () => {}, // Keep what we have; saving still checks on the server.
      );
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", load);
    return () => {
      stale = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", load);
    };
  }, [mode]);

  const picked = accounts.filter((a) => selected.includes(a.id));
  const media = uploads.flatMap((u) => (u.media ? [u.media] : []));
  const format = inferFormat(media);
  const uploading = uploads.some((u) => u.state === "uploading");
  const wantsTitle = picked.some((a) => CAPABILITIES[a.network].requiresTitle);
  const canQueue = picked.some((a) => queueAccountIds.includes(a.id));

  const issues = useMemo(
    () =>
      picked.flatMap((a) => {
        const caps = CAPABILITIES[a.network];
        return validatePost(caps, {
          account: { network: a.network, kind: caps.accountKinds[0]!, remoteId: a.id, displayName: a.name },
          format: formatForNetwork(format, caps),
          caption,
          title: title || undefined,
          media: media.map((m, i) => ({ ...m, id: String(i), url: "about:blank" })),
          visibility,
          idempotencyKey: "preview",
        }).map((issue) => `${caps.displayName}: ${issue.message}`);
      }),
    [picked, format, caption, title, media, visibility],
  );

  async function addFiles(files: FileList | null) {
    if (!files) return;
    const supabase = createClient();
    for (const file of Array.from(files)) {
      const key = crypto.randomUUID();
      const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
      if (!kind) {
        setUploads((u) => [...u, { key, name: file.name, state: "error", error: "Only images and videos can be posted." }]);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        setUploads((u) => [...u, { key, name: file.name, state: "error", error: "Files can be up to 50 MB for now." }]);
        continue;
      }
      setUploads((u) => [...u, { key, name: file.name, state: "uploading" }]);
      const ext = (file.name.split(".").pop() ?? "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
      const path = `${workspaceId}/uploads/${key}.${ext}`;
      const [info, { error: uploadError }] = await Promise.all([
        readMediaInfo(file),
        supabase.storage.from("post-media").upload(path, file, { contentType: file.type, upsert: false }),
      ]);
      setUploads((u) =>
        u.map((x) =>
          x.key !== key
            ? x
            : uploadError
              ? { ...x, state: "error", error: "Upload failed. Remove it and try again." }
              : {
                  ...x,
                  state: "done",
                  media: {
                    path,
                    kind,
                    mimeType: file.type,
                    sizeBytes: file.size,
                    width: info.width,
                    height: info.height,
                    durationSeconds: info.durationSeconds,
                  },
                },
        ),
      );
    }
  }

  async function removeUpload(upload: Upload) {
    setUploads((u) => u.filter((x) => x.key !== upload.key));
    if (upload.media && !upload.saved) await createClient().storage.from("post-media").remove([upload.media.path]);
  }

  function submit() {
    setError(null);
    start(async () => {
      const save = initial ? updatePost.bind(null, initial.postId, initial.updatedAt) : createPost;
      const result = await save({
        caption,
        title: title || undefined,
        visibility,
        connectionIds: selected,
        media,
        campaignId: campaignId || null,
        ideaId: initial ? undefined : startFrom?.ideaId,
        when: mode === "schedule" ? { mode, at: new Date(at).toISOString() } : { mode },
      });
      if (result.ok) router.push("/posts");
      else setError({ message: result.error, issues: result.issues });
    });
  }

  const blocked =
    pending || uploading || (mode !== "draft" && (picked.length === 0 || issues.length > 0)) || (mode === "queue" && !canQueue);

  return (
    <form
      className="grid gap-6 lg:grid-cols-[1fr_18rem]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="space-y-5">
        {wantsTitle ? (
          <div>
            <label htmlFor="title" className={ui.label}>Title <span className="font-normal text-muted">(YouTube)</span></label>
            <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} className={ui.input} />
          </div>
        ) : null}
        <div>
          <label htmlFor="caption" className={ui.label}>Caption</label>
          <textarea
            id="caption"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            rows={8}
            className={ui.input}
            placeholder="What's this post about?"
          />
          <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted" aria-live="polite">
            {[...new Set(picked.map((a) => a.network))].map((n) => {
              const max = CAPABILITIES[n].maxCaptionLength;
              const used = characterCount(caption);
              return (
                <span key={n} className={used > max ? "text-spectrum-red" : undefined}>
                  {NETWORK_LABELS[n]} {used.toLocaleString()}/{max.toLocaleString()}
                </span>
              );
            })}
          </p>
          {aiEnabled ? (
            <AiWriter networks={[...new Set(picked.map((a) => a.network))]} draft={caption} onPick={setCaption} />
          ) : null}
        </div>

        <div>
          <label htmlFor="media" className={ui.label}>Video or images</label>
          <input
            id="media"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-raised file:px-3 file:py-2 file:font-semibold file:text-ink"
          />
          {uploads.length ? (
            <ul className="mt-3 space-y-2">
              {uploads.map((u) => (
                <li key={u.key} className="flex items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2 text-sm">
                  <span className="truncate">
                    {u.name}{" "}
                    <span className={u.state === "error" ? "text-spectrum-red" : "text-muted"}>
                      {u.state === "uploading" ? "Uploading…" : u.state === "error" ? u.error : "Ready"}
                    </span>
                  </span>
                  <button type="button" className="text-muted underline" onClick={() => void removeUpload(u)}>Remove</button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {issues.length && mode !== "draft" ? (
          <ul className={`${ui.error} list-disc space-y-1 pl-6`} aria-live="polite">
            {issues.map((i) => <li key={i}>{i}</li>)}
          </ul>
        ) : null}
        {error ? (
          <div role="alert" className={ui.error}>
            <p>{error.message}</p>
            {error.issues ? <ul className="mt-1 list-disc pl-5">{error.issues.map((i) => <li key={i}>{i}</li>)}</ul> : null}
          </div>
        ) : null}
      </div>

      <aside className="space-y-5">
        <fieldset className={ui.card}>
          <legend className="px-1 text-sm font-semibold text-ink">Post to</legend>
          <ul className="space-y-2">
            {accounts.map((a) => (
              <li key={a.id}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={selected.includes(a.id)}
                    onChange={(e) => setSelected((s) => (e.target.checked ? [...s, a.id] : s.filter((x) => x !== a.id)))}
                  />
                  <span>
                    <span className="block font-semibold text-ink">{a.name || NETWORK_LABELS[a.network]}</span>
                    <span className="block text-muted">
                      {NETWORK_LABELS[a.network]}
                      {a.ready ? "" : " · posting not switched on yet"}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset className={ui.card}>
          <legend className="px-1 text-sm font-semibold text-ink">Who can see it</legend>
          {(["public", "private"] as const).map((v) => (
            <label key={v} className="flex items-center gap-2 py-1 text-sm">
              <input type="radio" name="visibility" checked={visibility === v} onChange={() => setVisibility(v)} />
              {v === "public" ? "Everyone" : "Only me"}
            </label>
          ))}
          {picked.some((a) => a.network === "tiktok") ? (
            <p className="mt-2 text-xs text-muted">Until TikTok approves Amplivid, TikTok posts can only be &quot;Only me&quot;.</p>
          ) : null}
        </fieldset>

        <fieldset className={ui.card}>
          <legend className="px-1 text-sm font-semibold text-ink">When</legend>
          {(
            [
              ["now", "Post now"],
              ["schedule", "Schedule"],
              ["queue", "Add to queue"],
              ["draft", "Save as draft"],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 py-1 text-sm">
              <input type="radio" name="when" checked={mode === value} onChange={() => setMode(value)} />
              {label}
            </label>
          ))}
          {mode === "schedule" ? (
            <input
              type="datetime-local"
              aria-label="Date and time"
              value={at}
              min={localDateTimeValue(new Date())}
              onChange={(e) => setAt(e.target.value)}
              className={`${ui.input} mt-2`}
            />
          ) : null}
          {mode === "queue" ? (
            <p className="mt-2 text-xs text-muted" aria-live="polite">
              {canQueue ? (
                picked.length > 1 ? (
                  "It goes out to all the accounts you picked at once, at their next open posting time."
                ) : (
                  "It goes out at this account's next open posting time."
                )
              ) : (
                <>
                  {picked.length ? "The accounts you picked have no posting times yet. " : "Pick an account first. "}
                  <Link href="/queue" className="underline">Set posting times</Link>
                </>
              )}
            </p>
          ) : null}
        </fieldset>

        {campaigns.length ? (
          <div className={ui.card}>
            <label htmlFor="campaign" className={ui.label}>Campaign</label>
            <select id="campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className={ui.input}>
              <option value="">No campaign</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        ) : null}

        <button type="submit" disabled={blocked} className={`${ui.primary} w-full`}>
          {pending ? "Saving…" : mode === "now" ? "Post now" : mode === "schedule" ? (initial ? "Save and schedule" : "Schedule post") : mode === "queue" ? "Add to queue" : "Save draft"}
        </button>
      </aside>
    </form>
  );
}
