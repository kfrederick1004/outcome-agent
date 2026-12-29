import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  BetaMessageParam,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { RejectedReason, ScoreReason } from "@outcome/db";
import { renderPosting, type PostingForScoring } from "./prompt";
import { addUsage, usageCost, zeroUsage, type TokenUsage } from "./pricing";
import { FitScoreInputSchema, TOOL_NAME, fitScoreTool, type FitScoreInput } from "./schema";
import { verifyCitations } from "./verify";

export type CreateMessage = (params: MessageCreateParamsNonStreaming) => Promise<BetaMessage>;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type ScoringConfig = { model: string; effort: Effort; maxTokens: number };

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  model: "claude-opus-5-5",
  effort: "medium",
  maxTokens: 16_000,
};

export type ScoreOutcome =
  | {
      ok: true;
      /** The model that produced the answer: the requested one, or a server-side fallback. */
      model: string;
      input: FitScoreInput;
      reasons: ScoreReason[];
      rejected: RejectedReason[];
      usage: TokenUsage;
    }
  | { ok: false; error: string; usage: TokenUsage };

/** Raised for failures that will hit every posting (bad key, no access); the run should stop. */
export class ScoringAbortError extends Error {
  override name = "ScoringAbortError";
}

const MAX_ATTEMPTS = 2;

/**
 * Scores one posting. Claude Opus 5.5 does not accept a forced tool_choice, so the prompt
 * asks for the tool and the reply is checked: if there is no tool call, or its input fails
 * validation, or no reason's citations check out, Claude gets one more turn with the problem.
 */
export async function scorePosting(args: {
  createMessage: CreateMessage;
  config: ScoringConfig;
  systemPrompt: string;
  posting: PostingForScoring;
  factKeys: ReadonlySet<string>;
}): Promise<ScoreOutcome> {
  const { createMessage, config, systemPrompt, posting, factKeys } = args;
  const messages: BetaMessageParam[] = [{ role: "user", content: renderPosting(posting) }];
  let usage = zeroUsage();
  let lastProblem = "no response";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: BetaMessage;
    try {
      res = await createMessage({
        model: config.model,
        max_tokens: config.maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: config.effort },
        // Same instructions and profile for every posting: cache them, vary only the posting.
        system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
        tools: [fitScoreTool],
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new ScoringAbortError(`Anthropic API rejected the credentials: ${err.message}`);
      }
      if (err instanceof Anthropic.APIError) {
        return { ok: false, error: `Anthropic API error${err.status ? ` ${err.status}` : ""}: ${err.message}`, usage };
      }
      // Anything else (no credentials configured, a bad request built locally) fails the same
      // way for every posting, so stop rather than repeat it.
      throw new ScoringAbortError(
        `Could not call the Anthropic API: ${(err as Error).message}\n` +
          "Set ANTHROPIC_API_KEY in .env, or run `ant auth login`.",
      );
    }
    usage = addUsage(usage, usageCost(config.model, res.usage));

    if (res.stop_reason === "refusal") {
      const category = res.stop_details?.category ?? "unspecified";
      return { ok: false, error: `declined by the model (category: ${category})`, usage };
    }
    if (res.stop_reason === "max_tokens") {
      return { ok: false, error: `hit max_tokens (${config.maxTokens}) before finishing`, usage };
    }

    const toolUse = res.content.find((b) => b.type === "tool_use" && b.name === TOOL_NAME);
    messages.push({ role: "assistant", content: res.content });

    if (!toolUse || toolUse.type !== "tool_use") {
      lastProblem = "did not call record_fit_score";
      messages.push({ role: "user", content: `Record the result by calling ${TOOL_NAME}.` });
      continue;
    }

    const parsed = FitScoreInputSchema.safeParse(toolUse.input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      lastProblem = `invalid tool input (${issues.join("; ")})`;
      messages.push(toolError(toolUse.id, `Invalid input:\n${issues.join("\n")}\nCall ${TOOL_NAME} again.`));
      continue;
    }

    const { reasons, rejected } = verifyCitations(parsed.data, posting.descriptionText, factKeys);
    if (reasons.length === 0) {
      lastProblem = "no reason had valid citations";
      const detail = rejected.map((r) => `- "${r.postingQuote}": ${r.problems.join("; ")}`).join("\n");
      messages.push(
        toolError(
          toolUse.id,
          `None of the reasons could be verified:\n${detail}\nQuote lines exactly as they appear in the posting and use only listed fact keys. Call ${TOOL_NAME} again.`,
        ),
      );
      continue;
    }

    return { ok: true, model: res.model, input: parsed.data, reasons, rejected, usage };
  }

  return { ok: false, error: `${lastProblem} after ${MAX_ATTEMPTS} attempts`, usage };
}

function toolError(toolUseId: string, text: string): BetaMessageParam {
  return { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: true, content: text }] };
}
