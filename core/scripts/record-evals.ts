/**
 * Replaces the hand-written Claude fixtures with real responses: one call per fixture case on the
 * matching model (9 calls, about a cent). Needs ANTHROPIC_API_KEY or `ant auth login`.
 */
import { writeFileSync } from "node:fs";
import settingsJson from "../../outcome.settings.json" with { type: "json" };
import { anthropicCaller, ClaudeMatchOutput, MATCH_PROMPT, postingForPrompt, profileForPrompt, resolveSettings, SAMPLE_JOBS, SAMPLE_PROFILES } from "../src/index";
import { CLAUDE_FIXTURE_CASES } from "../evals/cases";
import { fixtureName, MATCH_FIXTURES } from "../evals/fixture-caller";

const settings = resolveSettings(settingsJson, process.env);
const call = anthropicCaller();
for (const c of CLAUDE_FIXTURE_CASES) {
  const job = SAMPLE_JOBS.find((j) => j.id === c.jobId)!;
  const res = await call({
    model: settings.models.matching,
    system: MATCH_PROMPT.system,
    user: `<profile>\n${profileForPrompt(SAMPLE_PROFILES[c.profileId])}\n</profile>\n\n<posting>\n${postingForPrompt(job)}\n</posting>`,
    schema: ClaudeMatchOutput,
    maxTokens: settings.demo.maxOutputTokens.match,
    effort: "low",
    fallbacks: false,
  });
  const record = { _source: `Recorded from ${res.model} with prompt ${MATCH_PROMPT.version} on ${new Date().toISOString().slice(0, 10)}.`, model: res.model, output: res.output };
  writeFileSync(`${MATCH_FIXTURES}/${fixtureName(c.profileId, c.jobId)}`, `${JSON.stringify(record, null, 1)}\n`);
  console.log(`${c.profileId}/${c.jobId}: recorded (${res.usage.inputTokens} in, ${res.usage.outputTokens} out)`);
}
