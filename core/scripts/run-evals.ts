/**
 * Prints the eval report. Free by default: the keyword matcher on all 45 cases, and the Claude
 * matcher on its recorded fixtures. `--live` runs the Claude matcher against the API on every
 * case instead (45 calls on the matching model, a few cents; needs credentials).
 */
import settingsJson from "../../outcome.settings.json" with { type: "json" };
import { anthropicCaller, ClaudeMatcher, KeywordMatcher, resolveSettings } from "../src/index";
import { CLAUDE_FIXTURE_CASES, EVAL_CASES } from "../evals/cases";
import { fixtureCaller } from "../evals/fixture-caller";
import { formatReport, runEval } from "../evals/run";

const settings = resolveSettings(settingsJson, process.env);
const live = process.argv.includes("--live");
const keyword = await runEval(new KeywordMatcher(() => new Date("2026-12-18T12:00:00Z")), EVAL_CASES);
console.log(formatReport(keyword), "\n");
const claude = new ClaudeMatcher(live ? anthropicCaller() : fixtureCaller(), { model: settings.models.matching, maxTokens: settings.demo.maxOutputTokens.match });
const report = await runEval(claude, live ? EVAL_CASES : CLAUDE_FIXTURE_CASES);
console.log(formatReport({ ...report, engine: `${report.engine}${live ? " (live)" : " (recorded fixtures)"}` }));
if (keyword.accuracy < 1 || report.accuracy < 0.8) process.exitCode = 1;
