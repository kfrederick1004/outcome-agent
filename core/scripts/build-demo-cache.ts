/**
 * Precomputes the demo's results for every sample profile × sample job, so the common demo path
 * costs nothing. Free by default (keyword matcher + template drafts). With `--claude` it uses
 * Claude for matching and for the drafts of strong and partial matches: 45 cheap matching calls
 * plus about 12 drafting calls on the stronger model. Needs ANTHROPIC_API_KEY or `ant auth login`.
 *
 *   pnpm demo:cache            # free
 *   pnpm demo:cache --claude   # paid, a few cents to a dollar
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import settingsJson from "../../outcome.settings.json" with { type: "json" };
import {
  anthropicCaller,
  cacheKey,
  ClaudeDrafter,
  ClaudeMatcher,
  KeywordMatcher,
  resolveSettings,
  SAMPLE_JOBS,
  SAMPLE_PROFILES,
  TemplateDrafter,
  type DemoCache,
} from "../src/index";

const BUILT_AT = new Date("2026-12-18T12:00:00Z");
const useClaude = process.argv.includes("--claude");
const settings = resolveSettings(settingsJson, process.env);
const keyword = new KeywordMatcher(() => BUILT_AT);
const template = new TemplateDrafter();
const call = useClaude ? anthropicCaller() : null;
const matcher = call ? new ClaudeMatcher(call, { model: settings.models.matching, maxTokens: settings.demo.maxOutputTokens.match }) : keyword;
const drafter = call ? new ClaudeDrafter(call, { model: settings.models.drafting, maxTokens: settings.demo.maxOutputTokens.draft }) : template;

const cache: DemoCache = { builtAt: BUILT_AT.toISOString(), engines: { match: matcher.engine, draft: drafter.engine }, entries: {} };
for (const [profileId, profile] of Object.entries(SAMPLE_PROFILES)) {
  for (const job of SAMPLE_JOBS) {
    const match = await matcher.match(profile, job);
    const draft = match.verdict === "none" ? template.draftSync(profile, job, match) : await drafter.draft(profile, job, match);
    cache.entries[cacheKey(profileId, job.id)] = { match, draft };
    process.stdout.write(`${profileId}/${job.id} ${match.score} ${match.verdict}\n`);
  }
}
const out = fileURLToPath(new URL("../src/demo/cache.json", import.meta.url));
writeFileSync(out, `${JSON.stringify(cache, null, 1)}\n`);
console.log(`Wrote ${Object.keys(cache.entries).length} entries to ${out}`);
