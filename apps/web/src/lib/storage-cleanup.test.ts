import { describe, expect, it } from "vitest";
import { type BucketApi, removeFolder } from "./storage-cleanup";

/** In-memory bucket: a set of file paths; folders exist while they hold files. */
function fakeBucket(paths: string[], fail?: { list?: string; remove?: boolean }): BucketApi & { files: Set<string> } {
  const files = new Set(paths);
  return {
    files,
    async list(path, { limit, offset }) {
      if (fail?.list === path) return { data: null, error: { message: "boom" } };
      const names = new Map<string, string | null>();
      for (const f of [...files].sort()) {
        if (!f.startsWith(`${path}/`)) continue;
        const [head, ...rest] = f.slice(path.length + 1).split("/");
        names.set(head!, rest.length ? null : "id");
      }
      const all = [...names].map(([name, id]) => ({ name, id }));
      return { data: all.slice(offset, offset + limit), error: null };
    },
    async remove(targets) {
      if (fail?.remove) return { error: { message: "denied" } };
      for (const t of targets) files.delete(t);
      return { error: null };
    },
  };
}

describe("removeFolder", () => {
  it("removes files in nested folders and leaves other workspaces alone", async () => {
    const bucket = fakeBucket(["ws1/uploads/a.mp4", "ws1/uploads/b.png", "ws1/ai/images/c.png", "ws2/uploads/keep.png"]);
    expect(await removeFolder(bucket, "ws1")).toBe(3);
    expect([...bucket.files]).toEqual(["ws2/uploads/keep.png"]);
  });

  it("pages through folders with more files than one listing returns", async () => {
    const many = Array.from({ length: 2300 }, (_, i) => `ws1/uploads/${String(i).padStart(5, "0")}.png`);
    const bucket = fakeBucket(many);
    expect(await removeFolder(bucket, "ws1")).toBe(2300);
    expect(bucket.files.size).toBe(0);
  });

  it("returns 0 for an empty workspace", async () => {
    expect(await removeFolder(fakeBucket([]), "ws1")).toBe(0);
  });

  it("stops with an error when listing fails", async () => {
    await expect(removeFolder(fakeBucket(["ws1/uploads/a.png"], { list: "ws1/uploads" }), "ws1")).rejects.toThrow(/Listing ws1\/uploads failed/);
  });

  it("stops with an error when deleting fails, keeping the files", async () => {
    const bucket = fakeBucket(["ws1/uploads/a.png"], { remove: true });
    await expect(removeFolder(bucket, "ws1")).rejects.toThrow(/Deleting files/);
    expect(bucket.files.size).toBe(1);
  });
});
