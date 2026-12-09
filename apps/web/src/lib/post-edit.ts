/** Target states that mean no network has been asked to publish anything yet. */
const UNSENT = new Set(["draft", "scheduled"]);

/**
 * A post can be edited while it is a draft or scheduled and none of its
 * accounts has started going out. Once one has (publishing, processing,
 * published or failed after an attempt), changing the post would make
 * Amplivid's record differ from what the network received.
 */
export function isEditable(postStatus: string, targetStatuses: readonly string[]): boolean {
  if (postStatus !== "draft" && postStatus !== "scheduled") return false;
  return targetStatuses.every((s) => UNSENT.has(s));
}

/** What to tell the person when `save_post_edit` refuses or fails. Nothing was changed in either case. */
export function editError(error: { code?: string; message?: string }): string {
  if (error.message?.includes("post_not_editable")) {
    return "This post has already started going out, so it can't be changed. Create a new post instead.";
  }
  if (error.message?.includes("post_changed")) {
    return "This post was changed somewhere else after you opened it. Reload the page to see the latest version, then make your changes again.";
  }
  if (error.message?.includes("post_not_found")) return "That post was not found.";
  return "Couldn't save your changes. Nothing was changed, so try again.";
}
