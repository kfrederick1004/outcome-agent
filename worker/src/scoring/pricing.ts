import type { BetaUsage } from "@anthropic-ai/sdk/resources/beta/messages/messages";

/**
 * USD per million tokens, from Anthropic's published pricing (December 2026). Cache writes
 * use the 5-minute rate (1.25x input). A model missing here records a null cost rather than
 * a guess. Update when prices change: https://platform.claude.com/docs/en/about-claude/pricing
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
};

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  /** null when a model that ran has no price entry. */
  costUsd: number | null;
};

export const zeroUsage = (): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  costUsd: 0,
});

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    costUsd: a.costUsd === null || b.costUsd === null ? null : round6(a.costUsd + b.costUsd),
  };
}

type Counts = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

function price(model: string, c: Counts): TokenUsage {
  const p = PRICES[model];
  const usage = {
    inputTokens: c.input_tokens,
    outputTokens: c.output_tokens,
    cacheReadInputTokens: c.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: c.cache_creation_input_tokens ?? 0,
  };
  const costUsd = p
    ? round6(
        (usage.inputTokens * p.input +
          usage.outputTokens * p.output +
          usage.cacheReadInputTokens * p.cacheRead +
          usage.cacheCreationInputTokens * p.cacheWrite) /
          1_000_000,
      )
    : null;
  return { ...usage, costUsd };
}

/**
 * Tokens and cost for one response. When a server-side fallback served part of the turn,
 * `usage.iterations` splits the tokens by model, and each part is priced at its own model.
 */
export function usageCost(requestedModel: string, usage: BetaUsage): TokenUsage {
  const iterations = usage.iterations ?? [];
  if (!iterations.some((i) => i.type === "fallback_message")) return price(requestedModel, usage);
  return iterations.reduce(
    (total, it) => addUsage(total, price(it.type === "fallback_message" ? it.model : requestedModel, it)),
    zeroUsage(),
  );
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
