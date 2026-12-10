import { NETWORK_LABELS } from "@hypervivid/core";
import { ui } from "@/components/app/ui";
import { isEditable } from "@/lib/post-edit";
import { type PostView, summarize, type TargetStatus } from "@/lib/posts";
import { PostActions } from "./post-actions";

const TONES = {
  muted: "bg-raised text-body",
  cyan: "bg-cyan/15 text-cyan",
  green: "bg-spectrum-green/15 text-spectrum-green",
  red: "bg-spectrum-red/15 text-spectrum-red",
  yellow: "bg-spectrum-yellow/15 text-spectrum-yellow",
} as const;

const TARGET_LABEL: Record<TargetStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  publishing: "Publishing",
  processing: "Processing at the network",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
};

function When({ iso }: { iso: string | null }) {
  if (!iso) return <span className="text-muted">No time set</span>;
  return <time dateTime={iso} suppressHydrationWarning>{new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>;
}

export function PostList({ posts, empty }: { posts: PostView[]; empty: string }) {
  if (posts.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul className="space-y-3">
      {posts.map((post) => {
        const summary = summarize(post);
        const canRetry = post.targets.some((t) => t.status === "failed" || t.status === "cancelled");
        const canCancel = post.status === "scheduled" && post.targets.some((t) => t.status === "scheduled");
        return (
          <li key={post.id} className={ui.card}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-ink">{post.title || post.caption || <span className="text-muted">No caption</span>}</p>
                <p className="mt-1 text-sm text-muted">
                  <When iso={post.publishAt} />
                  {post.mediaCount ? ` · ${post.mediaCount} file${post.mediaCount === 1 ? "" : "s"}` : ""}
                </p>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${TONES[summary.tone]}`}>{summary.label}</span>
            </div>
            {post.targets.length ? (
              <ul className="mt-3 space-y-1 text-sm">
                {post.targets.map((t) => (
                  <li key={t.id}>
                    <span className="font-semibold text-ink">{t.accountName ?? "Disconnected account"}</span>{" "}
                    <span className="text-muted">({NETWORK_LABELS[t.network]})</span>: {TARGET_LABEL[t.status]}
                    {t.status === "scheduled" && t.lastError ? <span className="text-muted"> · retrying soon</span> : null}
                    {t.remoteUrl ? (
                      <> · <a href={t.remoteUrl} target="_blank" rel="noreferrer" className="text-cyan underline">View</a></>
                    ) : null}
                    {t.status === "failed" && t.lastError ? <span className="block text-spectrum-red">{t.lastError}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <PostActions
              postId={post.id}
              canEdit={isEditable(post.status, post.targets.map((t) => t.status))}
              canCancel={canCancel}
              canRetry={canRetry}
            />
          </li>
        );
      })}
    </ul>
  );
}
