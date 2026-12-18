import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { Slide } from "../carousel";
import { buildCarouselPrompt, carouselOutput, cleanCarousel, type CarouselRequest } from "./carousel";
import type { CompetitorPost, ResearchInsights } from "../research";
import { buildInsightsPrompt, buildSearchTermsPrompt, cleanInsights, insightsOutput, searchTermsOutput, type ResearchBrief } from "./research";
import { buildCaptionPrompt, captionLimit, captionOptions, cleanOptions, type CaptionRequest } from "./captions";

/** AI writing is offered only when the server has an Anthropic API key. */
export function aiWritingEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export type CaptionResult = { ok: true; options: string[] } | { ok: false; reason: "refused" | "empty" };

/** Asks Claude for caption options. Throws on network and API errors; the caller turns those into a message. */
export async function writeCaptions(request: CaptionRequest): Promise<CaptionResult> {
  const client = new Anthropic({ maxRetries: 2, timeout: 45_000 });
  const { system, user } = buildCaptionPrompt(request);
  const response = await client.messages.parse({
    model: process.env.AI_WRITING_MODEL || "claude-sonnet-5-5",
    max_tokens: 4000,
    system,
    messages: [{ role: "user", content: user }],
    // Captions are short and the brief is simple, so low effort keeps this fast and cheap.
    output_config: { effort: "low", format: zodOutputFormat(captionOptions) },
  });
  if (response.stop_reason === "refusal") return { ok: false, reason: "refused" };
  const options = cleanOptions(response.parsed_output?.options ?? [], captionLimit(request.networks));
  return options.length ? { ok: true, options } : { ok: false, reason: "empty" };
}

export type CarouselResult = { ok: true; slides: Slide[]; caption: string } | { ok: false; reason: "refused" | "empty" };

/** Asks Claude to turn a script into carousel slides and a caption. Throws on network and API errors. */
export async function writeCarousel(request: CarouselRequest): Promise<CarouselResult> {
  const client = new Anthropic({ maxRetries: 2, timeout: 60_000 });
  const { system, user } = buildCarouselPrompt(request);
  const response = await client.messages.parse({
    model: process.env.AI_WRITING_MODEL || "claude-sonnet-5-5",
    max_tokens: 4000,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "low", format: zodOutputFormat(carouselOutput) },
  });
  if (response.stop_reason === "refusal") return { ok: false, reason: "refused" };
  const cleaned = response.parsed_output ? cleanCarousel(response.parsed_output) : null;
  return cleaned ? { ok: true, ...cleaned } : { ok: false, reason: "empty" };
}

/** Asks Claude for YouTube searches for a campaign. Returns none when it refuses. Throws on network and API errors. */
export async function writeSearchTerms(brief: ResearchBrief): Promise<string[]> {
  const client = new Anthropic({ maxRetries: 0, timeout: 20_000 });
  const { system, user } = buildSearchTermsPrompt(brief);
  const response = await client.messages.parse({
    model: process.env.AI_WRITING_MODEL || "claude-sonnet-5-5",
    max_tokens: 1000,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "low", format: zodOutputFormat(searchTermsOutput) },
  });
  if (response.stop_reason === "refusal") return [];
  return response.parsed_output?.queries ?? [];
}

/** Asks Claude what is working in other creators' posts and for ideas built on it. Null when there is nothing usable. */
export async function writeResearchInsights(brief: ResearchBrief, posts: readonly CompetitorPost[]): Promise<ResearchInsights | null> {
  const client = new Anthropic({ maxRetries: 0, timeout: 40_000 });
  const { system, user, used } = buildInsightsPrompt(brief, posts);
  if (used === 0) return null;
  const response = await client.messages.parse({
    model: process.env.AI_WRITING_MODEL || "claude-sonnet-5-5",
    max_tokens: 4000,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "low", format: zodOutputFormat(insightsOutput) },
  });
  if (response.stop_reason === "refusal") return null;
  return cleanInsights(response.parsed_output);
}
