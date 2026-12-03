import type { NetworkCapabilities, PostFormat } from "@hypervivid/publishers";

/**
 * A post has one format in Amplivid; networks name the same thing
 * differently. A vertical video is a TikTok video, a YouTube Short or a
 * Reel, so "video" becomes "short_video" where a network only takes that.
 */
export function formatForNetwork(format: PostFormat, capabilities: NetworkCapabilities): PostFormat {
  if (capabilities.formats.includes(format)) return format;
  if (format === "video" && capabilities.formats.includes("short_video")) return "short_video";
  if (format === "short_video" && capabilities.formats.includes("video")) return "video";
  if (format === "image" && capabilities.formats.includes("carousel")) return "carousel";
  return format;
}

/** The post's format from what is attached to it. */
export function inferFormat(media: readonly { kind: "image" | "video" }[]): PostFormat {
  if (media.length === 0) return "text";
  if (media.some((m) => m.kind === "video")) return "video";
  return media.length === 1 ? "image" : "carousel";
}
