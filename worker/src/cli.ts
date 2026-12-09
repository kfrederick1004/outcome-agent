import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { createDb, loadRootEnv } from "@outcome/db";
import { readWorkerConfig } from "./config";
import { createLocalEmbedder, type Embedder } from "./ranking/embedder";
import { runWorker } from "./run";
import type { CreateMessage } from "./scoring/score";

const { values } = parseArgs({
  options: {
    "no-score": { type: "boolean", default: false },
    "no-claude": { type: "boolean", default: false },
    limit: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm worker:run [--no-score] [--no-claude] [--limit N]

  Ingests postings, ranks them locally for free, then has Claude score the top ones
  if SCORING_MAX_PER_RUN (or --limit) is above 0.

  --no-score   ingest only; no ranking and no Claude calls
  --no-claude  ingest and rank locally; no Claude calls
  --limit N    Claude scores at most N postings this run (default SCORING_MAX_PER_RUN, 0)`);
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

let embedder: Embedder | undefined;
if (!values["no-score"]) {
  console.log("Loading the local ranking model (first run downloads about 33 MB)…");
  try {
    embedder = await createLocalEmbedder();
  } catch (err) {
    console.error(`Could not load the local ranking model: ${(err as Error).message}`);
    console.error("It downloads from huggingface.co on first use. Check your connection, or run with --no-score.");
    process.exit(1);
  }
}

let createMessage: CreateMessage | undefined;
if (embedder && !values["no-claude"] && config.maxToScore > 0) {
  // Credentials: ANTHROPIC_API_KEY, or a profile from `ant auth login`.
  const client = new Anthropic();
  createMessage = (params) => client.beta.messages.create(params);
}

const { db, close } = createDb();
try {
  const result = await runWorker({ db, embedder, createMessage, ...config, log: (line) => console.log(line) });
  const r = result.stats.ranking;
  const s = result.stats.scoring;
  console.log(`\nRun ${result.runId}: ${result.status}`);
  if ("ranked" in r) console.log(`Ranked ${r.ranked} postings locally (free)${r.failed.length ? `, ${r.failed.length} failed` : ""}.`);
  else console.log(`Ranking skipped: ${r.skipped}`);
  if ("scored" in s) {
    console.log(
      `Scored ${s.scored}, failed ${s.failed.length}, ${s.remaining} still unscored. ` +
        `Tokens in/out: ${result.usage.inputTokens}/${result.usage.outputTokens}` +
        (result.usage.cacheReadInputTokens ? `, cache reads ${result.usage.cacheReadInputTokens}` : "") +
        `. Cost: ${result.usage.costUsd === null ? "unknown (no price for model)" : `$${result.usage.costUsd.toFixed(4)}`}`,
    );
    if (s.unknownResumeLabels.length) console.log(`Unknown resume labels from Claude: ${s.unknownResumeLabels.join(", ")}`);
  } else {
    console.log(`Claude scoring skipped: ${s.skipped}`);
  }
  if (result.error) console.error(`Error: ${result.error}`);
  process.exitCode = result.status === "failed" ? 1 : 0;
} finally {
  await close();
}
