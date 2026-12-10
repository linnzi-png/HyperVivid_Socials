import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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
