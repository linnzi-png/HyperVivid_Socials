import { addToDraft, composeDraftKey, parseComposeDraft, type Handover } from "./compose-draft";

/**
 * Opens the Create page with slides or a video another page made. The
 * composer brings back an unsaved post kept in this browser, so the work is
 * handed over by adding it to that post, or by starting one. Browser only.
 */
export function handToComposer(workspaceId: string, known: { accountIds: string[]; campaignIds: string[] }, add: Handover): void {
  const storageKey = composeDraftKey(workspaceId);
  const kept = parseComposeDraft(window.localStorage.getItem(storageKey), { workspaceId, ...known });
  window.localStorage.setItem(storageKey, JSON.stringify(addToDraft(kept, add, known.accountIds)));
  // A full page load, not a client-side move: a Create page opened earlier is
  // kept by the browser with its old contents and would write those back
  // over the work just handed to it.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the full load is the point, see above
  window.location.assign("/compose");
}
