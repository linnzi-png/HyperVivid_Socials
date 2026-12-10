/** The slice of Supabase Storage's bucket API that cleanup needs; lets tests pass a fake. */
export interface BucketApi {
  list(
    path: string,
    options: { limit: number; offset: number },
  ): Promise<{ data: { name: string; id: string | null }[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ error: { message: string } | null }>;
}

const PAGE = 1000;
const MAX_DEPTH = 6;

/**
 * Deletes every file under `prefix`, walking subfolders. Storage lists one
 * folder at a time and marks folders with a null id; a folder disappears once
 * it is empty. Each pass lists from the start again, because removing files
 * brings the next ones to the front. Returns how many files were removed;
 * throws on the first storage error so the caller can stop before deleting
 * anything that depends on the files being gone.
 */
export async function removeFolder(bucket: BucketApi, prefix: string, depth = 0): Promise<number> {
  if (depth > MAX_DEPTH) throw new Error(`Storage folders under ${prefix} are nested too deep to clean up safely.`);
  let removed = 0;
  for (;;) {
    const { data, error } = await bucket.list(prefix, { limit: PAGE, offset: 0 });
    if (error) throw new Error(`Listing ${prefix} failed: ${error.message}`);
    const entries = data ?? [];
    let pass = 0;
    for (const entry of entries) {
      if (entry.id === null) pass += await removeFolder(bucket, `${prefix}/${entry.name}`, depth + 1);
    }
    const files = entries.filter((e) => e.id !== null).map((e) => `${prefix}/${e.name}`);
    if (files.length) {
      const { error: removeError } = await bucket.remove(files);
      if (removeError) throw new Error(`Deleting files under ${prefix} failed: ${removeError.message}`);
      pass += files.length;
    }
    removed += pass;
    if (entries.length < PAGE) return removed;
    // A full page that removed nothing would list the same entries forever.
    if (pass === 0) throw new Error(`Files under ${prefix} could not be removed.`);
  }
}
