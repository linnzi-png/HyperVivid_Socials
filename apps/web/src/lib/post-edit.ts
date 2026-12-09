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

/** Which items to add and which to remove to get from `current` to `wanted`. */
export function planChanges(current: readonly string[], wanted: readonly string[]): { add: string[]; remove: string[] } {
  const have = new Set(current);
  const want = new Set(wanted);
  return {
    add: [...want].filter((x) => !have.has(x)),
    remove: [...have].filter((x) => !want.has(x)),
  };
}
