/**
 * Records a real fit-score response for the Full-stack posting in the Greenhouse fixture,
 * scored against profile.example.yaml, into fixtures/claude/fit-score-fullstack.json.
 * Makes one or two Claude API calls (a few cents). Run: pnpm fixtures:record-claude
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { ProfileFileSchema, loadRootEnv, parseYamlFile } from "@outcome/db";
import { readWorkerConfig } from "../src/config";
import { loadPrompt, renderSystemPrompt } from "../src/scoring/prompt";
import { scorePosting } from "../src/scoring/score";
import { parseGreenhouseBoard } from "../src/sources/greenhouse";

const path = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

loadRootEnv();
const profileFile = path("profile.example.yaml");
const profile = parseYamlFile(profileFile, readFileSync(profileFile, "utf8"), ProfileFileSchema);
const forScoring = {
  facts: profile.facts,
  resumes: profile.resume_versions.map((r) => ({ label: r.label, notes: r.notes ?? null, isDefault: !!r.default })),
};
const board = JSON.parse(readFileSync(path("fixtures/greenhouse/anthropic-jobs.json"), "utf8"));
const posting = parseGreenhouseBoard(board, "anthropic").postings.find((p) => p.externalId === "5174743008");
if (!posting) throw new Error("Full-stack posting missing from the Greenhouse fixture");

const client = new Anthropic();
const responses: BetaMessage[] = [];
const result = await scorePosting({
  createMessage: async (params) => {
    const res = await client.beta.messages.create(params);
    responses.push(res);
    return res;
  },
  config: readWorkerConfig().scoring,
  systemPrompt: renderSystemPrompt(loadPrompt(), forScoring),
  posting,
  factKeys: new Set(profile.facts.map((f) => f.key)),
});

if (!result.ok) {
  console.error(`Scoring failed, fixture not written: ${result.error}`);
  process.exit(1);
}
// The tests expect the scoring response itself, which is the last one if a retry happened.
const out = path("fixtures/claude/fit-score-fullstack.json");
writeFileSync(out, `${JSON.stringify(responses.at(-1), null, 2)}\n`);
console.log(
  `Wrote ${out} (${responses.length} call${responses.length > 1 ? "s" : ""}, overall ${result.input.overall}, ` +
    `${result.reasons.length} verified reasons, ${result.rejected.length} rejected, $${result.usage.costUsd?.toFixed(4)})`,
);
console.log("Update fixtures/claude/README.md to say the fixture is now recorded, then run pnpm test.");
