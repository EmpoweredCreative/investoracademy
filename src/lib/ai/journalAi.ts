import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

/** The journal's AI model: reads chart and ticket images, reviews trades, coaches. */
export const JOURNAL_MODEL = "claude-opus-5-5";

/** Claude Opus 5.5 list prices, $ per million tokens (cache writes 1.25×, reads $0.20). */
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super("AI isn't set up: add ANTHROPIC_API_KEY to the server's environment.");
    this.name = "AiNotConfiguredError";
  }
}

export class AiDeclinedError extends Error {
  constructor(message = "Claude couldn't read that. Try a clearer screenshot.") {
    super(message);
    this.name = "AiDeclinedError";
  }
}

export const aiConfigured = () => !!process.env.ANTHROPIC_API_KEY;

export function costOf(usage: {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}): AiUsage {
  const cw = usage.cache_creation_input_tokens ?? 0;
  const cr = usage.cache_read_input_tokens ?? 0;
  const costUsd = (usage.input_tokens * PRICE.input + usage.output_tokens * PRICE.output + cw * PRICE.cacheWrite + cr * PRICE.cacheRead) / 1_000_000;
  return { inputTokens: usage.input_tokens + cw + cr, outputTokens: usage.output_tokens, costUsd };
}

export type ImageMedia = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export const imageBlock = (bytes: Uint8Array | Buffer, mediaType: ImageMedia) => ({
  type: "image" as const,
  source: { type: "base64" as const, media_type: mediaType, data: Buffer.from(bytes).toString("base64") },
});

/**
 * One structured call: images and text in, a value matching `schema` out.
 * Uses the server-side refusal fallback so a safety false-positive on a chart
 * screenshot is retried on another model instead of failing.
 */
export async function askStructured<S extends z.ZodType>({
  schema,
  system,
  content,
  effort = "medium",
  maxTokens = 8000,
}: {
  schema: S;
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[];
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}): Promise<{ output: z.infer<S>; usage: AiUsage }> {
  if (!aiConfigured()) throw new AiNotConfiguredError();
  const client = new Anthropic();
  const response = await client.beta.messages.parse({
    model: JOURNAL_MODEL,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal" || response.parsed_output == null) throw new AiDeclinedError();
  return { output: response.parsed_output as z.infer<S>, usage: costOf(response.usage) };
}

/** A journal AI failure as an HTTP status and a message you can act on, or null if it isn't one. */
export function aiErrorResponse(error: unknown): { status: number; error: string } | null {
  if (error instanceof AiNotConfiguredError) return { status: 503, error: error.message };
  if (error instanceof AiDeclinedError) return { status: 422, error: error.message };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return {
      status: 503,
      error: "The server's Anthropic API key was rejected. Put a current key from console.anthropic.com in ANTHROPIC_API_KEY (.env), then restart the server.",
    };
  }
  if (error instanceof Anthropic.RateLimitError) return { status: 429, error: "Claude is busy right now. Try again in a minute." };
  if (error instanceof Anthropic.APIError) return { status: 502, error: "Claude couldn't be reached. Try again shortly." };
  return null;
}
