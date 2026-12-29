import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { createDb, loadRootEnv, readDailyLimit, readMatchThreshold, readMaxAgeHours, readRequirePay } from "@outcome/db";
import { readWorkerConfig } from "./config";
import { loadSettings } from "./settings";
import { readDiscoveryConfig } from "./discovery/yc";
import { createGmailReader, createGmailSelfMailer, readGmailEnv } from "@outcome/db";
import { createLocalEmbedder, type Embedder } from "./ranking/embedder";
import { runWorker, type WorkerOptions } from "./run";
import type { CreateMessage } from "./scoring/score";

const { values } = parseArgs({
  options: {
    "no-score": { type: "boolean", default: false },
    "no-claude": { type: "boolean", default: false },
    "no-digest": { type: "boolean", default: false },
    "no-inbox": { type: "boolean", default: false },
    "no-discover": { type: "boolean", default: false },
    limit: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm worker:run [--no-score] [--no-claude] [--no-digest] [--no-inbox] [--no-discover] [--limit N]

  Finds new YC startup job boards (YC_DISCOVERY, on by default), ingests postings, ranks them locally for free, has Claude score the top ones if
  SCORING_MAX_PER_RUN (or --limit) is above 0, then emails you a digest of new matches
  if Gmail is set up (pnpm gmail:auth).

  --no-score   ingest only; no ranking, Claude calls or digest
  --no-claude  no Claude calls
  --no-digest  don't send the digest email
  --no-inbox   don't read Gmail for replies to your applications
  --no-discover  don't look for new YC startup job boards this run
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

let digest: WorkerOptions["digest"];
if (embedder && !values["no-digest"]) {
  const gmail = readGmailEnv(process.env);
  if (gmail.ok) {
    digest = { mailer: createGmailSelfMailer(gmail.value), threshold: readMatchThreshold(), maxAgeHours: readMaxAgeHours(), limit: readDailyLimit(), requirePay: readRequirePay() };
  } else {
    console.log(`Digest off: ${gmail.missing.join(", ")} not set. See docs/gmail-setup.md, then run pnpm gmail:auth.`);
  }
}

let inbox: WorkerOptions["inbox"];
if (!values["no-inbox"]) {
  const gmail = readGmailEnv(process.env);
  if (gmail.ok) inbox = { reader: createGmailReader(gmail.value) };
}

const discovery = values["no-discover"] ? undefined : (readDiscoveryConfig() ?? undefined);

const { db, close } = createDb();
try {
  const settings = loadSettings();
  const result = await runWorker({
    db,
    embedder,
    createMessage,
    digest,
    inbox,
    discovery,
    ...config,
    enabledSourceTypes: settings.sources.enabled,
    log: (line) => console.log(line),
  });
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
