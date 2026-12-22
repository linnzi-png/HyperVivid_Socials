"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { cancelPost, deletePost, retryPost } from "@/app/(app)/posts/actions";

export function PostActions({ postId, canEdit, canCancel, canRetry }: { postId: string; canEdit: boolean; canCancel: boolean; canRetry: boolean }) {
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const button = "text-sm font-semibold text-body underline hover:text-ink disabled:opacity-50";
  return (
    <div className="mt-3 flex flex-wrap gap-4">
      {canEdit ? (
        <Link href={`/posts/${postId}/edit`} className={button}>
          Edit
        </Link>
      ) : null}
      {canCancel ? (
        <button type="button" className={button} disabled={pending} onClick={() => start(() => cancelPost(postId))}>
          Cancel
        </button>
      ) : null}
      {canRetry ? (
        <button type="button" className={button} disabled={pending} onClick={() => {
            setProblem(null);
            start(async () => {
              const result = await retryPost(postId);
              if (result) setProblem(result.error);
            });
          }}>
          Post again now
        </button>
      ) : null}
      <button
        type="button"
        className={button}
        disabled={pending}
        onClick={() => {
          if (window.confirm("Delete this post from Amplivid? Anything already published stays on the network.")) {
            setProblem(null);
            start(async () => {
              const result = await deletePost(postId);
              if (result) setProblem(result.error);
            });
          }
        }}
      >
        Delete
      </button>
      {problem ? (
        <p role="alert" className="w-full text-sm text-body">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
