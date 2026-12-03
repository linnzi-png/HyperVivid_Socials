import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PostList } from "@/components/app/post-list";
import { ui } from "@/components/app/ui";
import { requireWorkspace } from "@/lib/auth";
import { listPosts } from "@/lib/posts";

export const metadata: Metadata = { title: "Posts" };

async function Posts() {
  const { workspace } = await requireWorkspace();
  return <PostList posts={await listPosts(workspace.id)} empty="No posts yet." />;
}

export default function PostsPage() {
  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className={ui.h1}>Posts</h1>
        <Link href="/compose" className={ui.primary}>Create a post</Link>
      </div>
      <Suspense fallback={<p className="text-muted">Loading posts…</p>}>
        <Posts />
      </Suspense>
    </>
  );
}
