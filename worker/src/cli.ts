import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { createDb, loadRootEnv } from "@outcome/db";
import { readWorkerConfig } from "./config";
import { runWorker } from "./run";
import type { CreateMessage } from "./scoring/score";

const { values } = parseArgs({
  options: {
    "no-score": { type: "boolean", default: false },
    limit: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm worker:run [--no-score] [--limit N]

  --no-score   ingest only; make no Claude calls
  --limit N    score at most N postings this run (default SCORING_MAX_PER_RUN, 25)`);
  process.exit(0);
}

loadRootEnv();
const config = readWorkerConfig();
if (values.limit !== undefined) {
  const n = Number(values.limit);
  if (!Number.isInteger(n) || n < 0) {
    console.error("--limit must be a whole number");
    process.exit(1);
  }
  config.maxToScore = n;
}

let createMessage: CreateMessage | undefined;
if (!values["no-score"]) {
  // Credentials: ANTHROPIC_API_KEY, or a profile from `ant auth login`.
  const client = new Anthropic();
  createMessage = (params) => client.beta.messages.create(params);
}

const { db, close } = createDb();
try {
  const result = await runWorker({ db, createMessage, ...config, log: (line) => console.log(line) });
  const s = result.stats.scoring;
  console.log(`\nRun ${result.runId}: ${result.status}`);
  if ("scored" in s) {
    console.log(
      `Scored ${s.scored}, failed ${s.failed.length}, ${s.remaining} still unscored. ` +
        `Tokens in/out: ${result.usage.inputTokens}/${result.usage.outputTokens}` +
        (result.usage.cacheReadInputTokens ? `, cache reads ${result.usage.cacheReadInputTokens}` : "") +
        `. Cost: ${result.usage.costUsd === null ? "unknown (no price for model)" : `$${result.usage.costUsd.toFixed(4)}`}`,
    );
    if (s.unknownResumeLabels.length) console.log(`Unknown resume labels from Claude: ${s.unknownResumeLabels.join(", ")}`);
  } else {
    console.log(`Scoring skipped: ${s.skipped}`);
  }
  if (result.error) console.error(`Error: ${result.error}`);
  process.exitCode = result.status === "failed" ? 1 : 0;
} finally {
  await close();
}
