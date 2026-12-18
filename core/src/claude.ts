import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

export type Effort = "low" | "medium" | "high";

export type StructuredRequest = {
  model: string;
  system: string;
  user: string;
  /** Output shape for structured outputs. Keep it simple (no numeric bounds); validate strictly afterwards. */
  schema: z.ZodType;
  maxTokens: number;
  effort: Effort;
  /** Re-run a declined request on a fallback model server-side (Opus and Sonnet 5.5; not Haiku). */
  fallbacks: boolean;
};

export type StructuredResponse = {
  output: unknown;
  model: string;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
};

/** One structured Claude call. Injected so tests and evals run on recorded responses, free. */
export type StructuredCaller = (req: StructuredRequest) => Promise<StructuredResponse>;

export class ClaudeCallError extends Error {
  override name = "ClaudeCallError";
  constructor(
    message: string,
    /** rate_limited and unavailable are worth a fallback; invalid means Claude answered badly. */
    readonly kind: "no_credentials" | "rate_limited" | "unavailable" | "refused" | "invalid",
  ) {
    super(message);
  }
}

/** The real caller, through the Anthropic SDK. The client is built lazily, from ANTHROPIC_API_KEY or an `ant auth login` profile. */
export function anthropicCaller(client?: Anthropic): StructuredCaller {
  let c = client;
  return async (req) => {
    try {
      c ??= new Anthropic();
      const common = {
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [{ role: "user" as const, content: req.user }],
      };
      const res = req.fallbacks
        ? await c.beta.messages.parse({
            ...common,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: req.effort, format: betaZodOutputFormat(req.schema) },
          })
        : await c.messages.parse({ ...common, output_config: { effort: req.effort, format: zodOutputFormat(req.schema) } });
      if (res.stop_reason === "refusal") throw new ClaudeCallError("Claude declined this request.", "refused");
      if (res.stop_reason === "max_tokens") throw new ClaudeCallError("Claude's answer was cut off at the token cap.", "invalid");
      return {
        output: res.parsed_output,
        model: res.model,
        stopReason: res.stop_reason,
        usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
      };
    } catch (err) {
      if (err instanceof ClaudeCallError) throw err;
      if (err instanceof Anthropic.RateLimitError) throw new ClaudeCallError("Claude is rate-limited right now.", "rate_limited");
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new ClaudeCallError("The Anthropic API key was rejected.", "no_credentials");
      }
      if (err instanceof Anthropic.APIConnectionError) throw new ClaudeCallError("Couldn't reach the Anthropic API.", "unavailable");
      if (err instanceof Anthropic.APIError) {
        throw new ClaudeCallError(`Anthropic API error${err.status ? ` ${err.status}` : ""}.`, err.status && err.status >= 500 ? "unavailable" : "invalid");
      }
      // The SDK throws a plain Error when no credentials are configured at all.
      throw new ClaudeCallError(`Couldn't call Claude: ${(err as Error).message}`, "no_credentials");
    }
  };
}

/** Validates Claude's structured output against the strict schema, with readable issues. */
export function validateOutput<T>(schema: z.ZodType<T>, output: unknown): T {
  const result = schema.safeParse(output);
  if (!result.success) {
    const issues = result.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new ClaudeCallError(`Claude's answer didn't match the expected shape (${issues.join("; ")}).`, "invalid");
  }
  return result.data;
}
