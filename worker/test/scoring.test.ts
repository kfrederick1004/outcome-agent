import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseGreenhouseBoard } from "../src/sources/greenhouse";
import { usageCost } from "../src/scoring/pricing";
import {
  loadPrompt,
  profileHash,
  renderSystemPrompt,
  type ProfileForScoring,
} from "../src/scoring/prompt";
import { fitScoreTool } from "../src/scoring/schema";
import { DEFAULT_SCORING_CONFIG, ScoringAbortError, scorePosting, type CreateMessage } from "../src/scoring/score";
import { fixturePath, greenhouseFixture, readFixture } from "./helpers";

const fullStack = parseGreenhouseBoard(greenhouseFixture(), "anthropic").postings.find(
  (p) => p.externalId === "5174743008",
)!;
const exampleProfile = parse(readFileSync(fixturePath("../profile.example.yaml"), "utf8")) as {
  facts: { key: string; kind: string; content: string }[];
  resume_versions: { label: string; notes?: string; default?: boolean }[];
};
const profile: ProfileForScoring = {
  facts: exampleProfile.facts,
  resumes: exampleProfile.resume_versions.map((r) => ({ label: r.label, notes: r.notes ?? null, isDefault: !!r.default })),
};
const factKeys = new Set(profile.facts.map((f) => f.key));
const systemPrompt = renderSystemPrompt(loadPrompt(), profile);

const recorded = () => readFixture<BetaMessage>("claude/fit-score-fullstack.json");
const toolInput = (m: BetaMessage) => {
  const block = m.content.find((b) => b.type === "tool_use");
  if (block?.type !== "tool_use") throw new Error("fixture has no tool_use block");
  return block.input as Record<string, any>;
};
const textOnly = (): BetaMessage => ({
  ...recorded(),
  content: [{ type: "text", text: "This looks like a strong fit.", citations: null }],
  stop_reason: "end_turn",
});

/** A createMessage that returns the given responses in order and records each request. */
function fakeCreate(...responses: (BetaMessage | Error)[]): CreateMessage & { calls: MessageCreateParamsNonStreaming[] } {
  const calls: MessageCreateParamsNonStreaming[] = [];
  const fn = async (params: MessageCreateParamsNonStreaming) => {
    calls.push(structuredClone(params));
    const next = responses.shift();
    if (!next) throw new Error("fakeCreate: no more responses");
    if (next instanceof Error) throw next;
    return next;
  };
  return Object.assign(fn, { calls });
}

const score = (createMessage: CreateMessage) =>
  scorePosting({ createMessage, config: DEFAULT_SCORING_CONFIG, systemPrompt, posting: fullStack, factKeys });

describe("fit-score prompt", () => {
  it("renders every fact key and resume label, with no leftover placeholders", () => {
    for (const f of profile.facts) expect(systemPrompt).toContain(`[${f.key}]`);
    expect(systemPrompt).toContain("- general-fullstack (default)");
    expect(systemPrompt).not.toMatch(/\{\{|\}\}/);
  });

  it("hashes the profile independent of order, and changes when a fact changes", () => {
    const reordered = { ...profile, facts: [...profile.facts].reverse() };
    expect(profileHash(reordered)).toBe(profileHash(profile));
    const edited = { ...profile, facts: profile.facts.map((f, i) => (i === 0 ? { ...f, content: "x" } : f)) };
    expect(profileHash(edited)).not.toBe(profileHash(profile));
  });
});

describe("scorePosting", () => {
  it("accepts the recorded response and verifies every citation", async () => {
    const create = fakeCreate(recorded());
    const result = await score(create);

    if (!result.ok) throw new Error(result.error);
    expect(result.rejected).toEqual([]);
    expect(result.reasons.length).toBe(toolInput(recorded()).reasons.length);
    expect(result.model).toBe(recorded().model);
    expect(result.usage.inputTokens).toBe(recorded().usage.input_tokens);
    expect(result.usage.costUsd).toBeGreaterThan(0);
    expect(create.calls).toHaveLength(1);
  });

  it("sends a strict tool, cached instructions, fallbacks and no forced tool_choice", async () => {
    const create = fakeCreate(recorded());
    await score(create);
    const req = create.calls[0]!;

    expect(req.model).toBe("claude-opus-5-5");
    expect(req.output_config).toEqual({ effort: "medium" });
    expect(req.betas).toContain("server-side-fallback-2026-07-01");
    expect(req.fallbacks).toBe("default");
    expect(req.tool_choice).toBeUndefined();
    expect(req.thinking).toBeUndefined();
    expect(req.tools).toEqual([fitScoreTool]);
    expect(fitScoreTool.strict).toBe(true);
    expect(req.system).toEqual([{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }]);
    expect(req.messages).toHaveLength(1);
    expect(String(req.messages[0]!.content)).toContain("Title: Senior Software Engineer, Full-stack");
  });

  it("rejects reasons whose quote or fact keys don't check out, and keeps the rest", async () => {
    const response = recorded();
    const reasons = toolInput(response).reasons;
    reasons[0].posting_quote = "Ten years of Rust required";
    reasons[1].fact_keys = ["made-up-fact"];
    reasons[2].fact_keys = [];
    reasons[2].polarity = "strength";

    const result = await score(fakeCreate(response));
    if (!result.ok) throw new Error(result.error);
    expect(result.rejected.map((r) => r.problems)).toEqual([
      ["posting_quote not found in posting"],
      ["unknown fact keys: made-up-fact"],
      ["strength cites no profile fact"],
    ]);
    expect(result.reasons).toHaveLength(reasons.length - 3);
  });

  it("matches quotes despite quotation marks, ellipses, case and curly punctuation", async () => {
    const response = recorded();
    const r = toolInput(response).reasons[0];
    r.posting_quote = `"…${r.posting_quote.toUpperCase().replace(/'/g, "’")}..."`;
    const result = await score(fakeCreate(response));
    if (!result.ok) throw new Error(result.error);
    expect(result.rejected).toEqual([]);
  });

  it("asks again when Claude answers in text instead of calling the tool", async () => {
    const create = fakeCreate(textOnly(), recorded());
    const result = await score(create);

    expect(result.ok).toBe(true);
    expect(create.calls).toHaveLength(2);
    const retry = create.calls[1]!.messages;
    expect(retry.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(retry[2]!.content).toMatch(/record_fit_score/);
    expect(result.usage.inputTokens).toBe(2 * recorded().usage.input_tokens);
  });

  it("returns the validation errors to Claude as a tool error, then gives up after two tries", async () => {
    const bad = () => {
      const m = recorded();
      toolInput(m).overall = 140;
      delete toolInput(m).summary;
      return m;
    };
    const create = fakeCreate(bad(), bad());
    const result = await score(create);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/invalid tool input .*overall.*summary.* after 2 attempts/);
    const toolResult = (create.calls[1]!.messages[2]!.content as any[])[0];
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "toolu_fixture_01", is_error: true });
    expect(toolResult.content).toMatch(/overall/);
    expect(result.usage.outputTokens).toBe(2 * recorded().usage.output_tokens);
  });

  it("retries when no reason has valid citations", async () => {
    const allBad = recorded();
    for (const r of toolInput(allBad).reasons) r.posting_quote = "not in the posting";
    const create = fakeCreate(allBad, recorded());
    const result = await score(create);
    expect(result.ok).toBe(true);
    expect((create.calls[1]!.messages[2]!.content as any[])[0].content).toMatch(/None of the reasons could be verified/);
  });

  it("reports a refusal without retrying", async () => {
    const refusal: BetaMessage = {
      ...textOnly(),
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: null, explanation: null } as BetaMessage["stop_details"],
    };
    const create = fakeCreate(refusal);
    const result = await score(create);
    expect(result).toMatchObject({ ok: false, error: "declined by the model (category: unspecified)" });
    expect(create.calls).toHaveLength(1);
  });

  it("records an API error as a failed score", async () => {
    const result = await score(fakeCreate(new Anthropic.InternalServerError(500, { message: "boom" }, "boom", new Headers())));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Anthropic API error 500/) });
  });

  it("aborts the run when the client can't make a request at all (no credentials)", async () => {
    const noCreds = new Anthropic.AnthropicError("Could not resolve authentication method.");
    await expect(score(fakeCreate(noCreds))).rejects.toThrow(/Could not call the Anthropic API[\s\S]*ant auth login/);
  });

  it("aborts the run on bad credentials", async () => {
    const authError = new Anthropic.AuthenticationError(401, { message: "invalid x-api-key" }, "invalid x-api-key", new Headers());
    await expect(score(fakeCreate(authError))).rejects.toBeInstanceOf(ScoringAbortError);
  });
});

describe("usageCost", () => {
  it("prices Claude Opus 5.5 tokens, including cache reads and writes", () => {
    const u = usageCost("claude-opus-5-5", {
      ...recorded().usage,
      input_tokens: 1_000_000,
      output_tokens: 100_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 100_000,
    });
    // $4 input + $2 output + $0.20 cache read + $0.50 cache write
    expect(u.costUsd).toBeCloseTo(6.7, 6);
  });

  it("prices a fallback-served turn at each model's own rate", () => {
    const u = usageCost("claude-opus-5-5", {
      ...recorded().usage,
      input_tokens: 2_000_000,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      iterations: [
        { type: "message", input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null },
        { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null },
      ] as any,
    });
    expect(u.costUsd).toBeCloseTo(4 + 5, 6);
  });

  it("records a null cost for a model with no price entry", () => {
    expect(usageCost("claude-unknown-9", recorded().usage).costUsd).toBeNull();
  });
});
