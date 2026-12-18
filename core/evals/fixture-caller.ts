import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { StructuredCaller } from "../src/claude";
import { SAMPLE_JOBS } from "../src/samples/jobs";
import { SAMPLE_PROFILES, type SampleProfileId } from "../src/samples/profiles";

export const MATCH_FIXTURES = fileURLToPath(new URL("../../fixtures/claude/match/", import.meta.url));

export const fixtureName = (profileId: string, jobId: string) => `${profileId}__${jobId}.json`;

/**
 * A StructuredCaller that answers from fixtures/claude/match/ instead of the API: it recognizes
 * which sample profile and posting a request is about and returns that case's recorded output.
 */
export function fixtureCaller(dir = MATCH_FIXTURES): StructuredCaller & { calls: number } {
  const fixtures = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const [profileId, jobId] = f.replace(/\.json$/, "").split("__") as [SampleProfileId, string];
      const job = SAMPLE_JOBS.find((j) => j.id === jobId)!;
      const data = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { model: string; output: unknown };
      return { headline: SAMPLE_PROFILES[profileId].headline, title: `Title: ${job.title}\nCompany: ${job.company}`, ...data };
    });
  const caller = (async (req) => {
    caller.calls++;
    const hit = fixtures.find((f) => req.user.includes(f.headline) && req.user.includes(f.title));
    if (!hit) throw new Error("No recorded response for this request");
    return { output: hit.output, model: hit.model, stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0 } };
  }) as StructuredCaller & { calls: number };
  caller.calls = 0;
  return caller;
}
