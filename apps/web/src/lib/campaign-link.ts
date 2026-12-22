/**
 * The web address a campaign sends people to, and putting it into a post:
 * on the closing slide or scene, and at the end of the caption. Plain text
 * work, so it runs the same on the server, in the browser and in tests.
 */
import { BODY_MAX, type Slide } from "./carousel";
import { SCENE_BODY_MAX, type PostFormat } from "./video";

export const LINK_MAX = 300;

/**
 * Tidies what someone typed into a full https address: "resumereadyhq.com"
 * becomes "https://resumereadyhq.com". Null when it isn't a web address.
 */
export function campaignLink(value: string): string | null {
  const typed = value.trim();
  if (!typed || /\s/.test(typed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed.replace(/^http:\/\//i, "https://") : `https://${typed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  // A sign-in inside the address never belongs in a public post.
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!/^[^.]+(\.[^.]+)+$/.test(url.hostname)) return null;
  const link = url.pathname === "/" && !url.search && !url.hash ? url.origin : url.href;
  return link.length <= LINK_MAX ? link : null;
}

/** The address as people say it: no "https://", no "www." and no trailing slash. */
export function linkLabel(link: string): string {
  return link.replace(/^https:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
}

/**
 * True when the text already gives this address, as its own address: not as
 * part of a longer one ("notexample.com", "example.com/other"). The site's
 * name can be in any case, the page after it has to match exactly.
 */
function mentions(text: string, label: string): boolean {
  const slash = label.indexOf("/");
  const host = slash === -1 ? label : label.slice(0, slash);
  const rest = slash === -1 ? "" : label.slice(slash);
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(`(?<![\\w.@-])${escaped}`, "gi");
  for (let match = found.exec(text); match; match = found.exec(text)) {
    const after = text.slice(match.index + match[0].length);
    if (after.startsWith(rest) && !/^(\/?[\w-]|\.\w)/.test(after.slice(rest.length))) return true;
  }
  return false;
}

/**
 * Adds a campaign's link to a post: on its last slide or scene, where the
 * call to action is, and at the end of its caption. Left alone wherever the
 * address is already there.
 */
export function withLink<P extends { slides: Slide[]; caption: string }>(format: PostFormat, post: P, link: string): P {
  const label = linkLabel(link);
  const has = (text: string) => mentions(text, label);
  const slides = post.slides.map((slide, index) => {
    const max = format === "video" ? SCENE_BODY_MAX : BODY_MAX;
    // An address too long for the slide stays in the caption only.
    if (index !== post.slides.length - 1 || has(`${slide.heading} ${slide.body}`) || [...label].length > max) return slide;
    // A video scene is one run of words. A carousel slide can give the address its own line.
    const joined = slide.body ? `${slide.body}${format === "video" ? " " : "\n"}${label}` : label;
    // Too long with the address added: the address matters more than the line it replaces.
    return { ...slide, body: [...joined].length <= max ? joined : label };
  });
  const caption = has(post.caption) ? post.caption : post.caption.trim() ? `${post.caption.trim()}\n\n${link}` : link;
  return { ...post, slides, caption };
}
