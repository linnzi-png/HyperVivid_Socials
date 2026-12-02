"use client";

import { useTransition } from "react";
import { cancelPost, deletePost, retryPost } from "@/app/(app)/posts/actions";

export function PostActions({ postId, canCancel, canRetry }: { postId: string; canCancel: boolean; canRetry: boolean }) {
  const [pending, start] = useTransition();
  const button = "text-sm font-semibold text-body underline hover:text-ink disabled:opacity-50";
  return (
    <div className="mt-3 flex flex-wrap gap-4">
      {canCancel ? (
        <button type="button" className={button} disabled={pending} onClick={() => start(() => cancelPost(postId))}>
          Cancel
        </button>
      ) : null}
      {canRetry ? (
        <button type="button" className={button} disabled={pending} onClick={() => start(() => retryPost(postId))}>
          Post again now
        </button>
      ) : null}
      <button
        type="button"
        className={button}
        disabled={pending}
        onClick={() => {
          if (window.confirm("Delete this post from Amplivid? Anything already published stays on the network.")) {
            start(() => deletePost(postId));
          }
        }}
      >
        Delete
      </button>
    </div>
  );
}
