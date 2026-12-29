import { describe, expect, it } from "vitest";
import { ClaudeMatcher, KeywordMatcher } from "../src/index";
import { CLAUDE_FIXTURE_CASES, EVAL_CASES } from "../evals/cases";
import { fixtureCaller } from "../evals/fixture-caller";
import { formatReport, runEval } from "../evals/run";

describe("match evals", () => {
  it("covers every sample profile × sample job", () => {
    expect(EVAL_CASES).toHaveLength(45);
    expect(new Set(EVAL_CASES.map((c) => c.expected))).toEqual(new Set(["strong", "partial", "none"]));
  });

  it("keyword matcher: every expected verdict", async () => {
    const report = await runEval(new KeywordMatcher(() => new Date("2026-12-18T12:00:00Z")), EVAL_CASES);
    expect(report.accuracy, formatReport(report)).toBe(1);
    expect(report.missedStrong).toBe(0);
  });

  it("Claude matcher on recorded responses: every expected verdict", async () => {
    const report = await runEval(new ClaudeMatcher(fixtureCaller(), { model: "claude-haiku-5-5", maxTokens: 2000 }), CLAUDE_FIXTURE_CASES);
    expect(CLAUDE_FIXTURE_CASES).toHaveLength(9);
    expect(report.accuracy, formatReport(report)).toBe(1);
  });
});
