import {
  scheduleFollowUps,
  watchInbox,
  type GmailReader,
  type InboxStats,
  type ReplyClassifier,
  LOCAL_MODEL_PREFIX,
  PREFERENCES_FACT_KEY,
  PreferencesSchema,
  postings,
  profileFacts,
  resumeVersions,
  runs,
  scores,
  sources,
  type Db,
  type RunStatus,
} from "@outcome/db";
import { and, desc, eq, isNull, notLike, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { sendDigest, type DigestStats } from "./digest";
import { discoverYc, type DiscoveryConfig, type DiscoveryStats } from "./discovery/yc";
import type { SelfMailer } from "@outcome/db";
import { ingestPostings, type IngestStats } from "./ingest";
import type { Embedder } from "./ranking/embedder";
import { RANKER_VERSION, prepareRanker, rankPosting, type RankerProfile } from "./ranking/rank";
import { addUsage, zeroUsage, type TokenUsage } from "./scoring/pricing";
import { loadPrompt, profileHash, renderSystemPrompt, type ProfileForScoring } from "./scoring/prompt";
import { ScoringAbortError, scorePosting, type CreateMessage, type ScoringConfig } from "./scoring/score";
import { fetchSource } from "./sources";
import type { FetchFn } from "./sources/types";
import { forEachConcurrent } from "./concurrency";

export type WorkerOptions = {
  db: Db;
  fetchFn?: FetchFn;
  /** Free local ranking of every new posting. Omit to skip ranking (and Claude, which ranks follow). */
  embedder?: Embedder;
  /** Claude scoring of the best-ranked postings. Omit, or set maxToScore to 0, to skip it. */
  createMessage?: CreateMessage;
  scoring: ScoringConfig;
  concurrency: number;
  /** Most postings Claude scores in one run, to bound cost. */
  maxToScore: number;
  /** Find YC startups' job boards and add them as sources before ingesting. Omit to skip it. */
  discovery?: DiscoveryConfig;
  /** Read replies to your applications in Gmail. Omit to skip it. */
  inbox?: { reader: GmailReader; classifier?: ReplyClassifier };
  /** The morning email to yourself. Omit to skip it. */
  digest?: { mailer: SelfMailer; threshold: number; maxAgeHours?: number; limit?: number; requirePay?: boolean };
  /** Source types to fetch (from outcome.settings.json). Omit for all. */
  enabledSourceTypes?: readonly string[];
  log?: (line: string) => void;
};

export type RunStats = {
  discovery: DiscoveryStats | { skipped: string } | { failed: string };
  sources: Record<string, IngestStats & { invalid: number }>;
  sourceErrors: { source: string; error: string }[];
  ranking:
    | { skipped: string }
    | { version: string; model: string; candidates: number; ranked: number; failed: { postingId: number; error: string }[] };
  scoring:
    | { skipped: string }
    | {
        promptVersion: string;
        model: string;
        candidates: number;
        attempted: number;
        scored: number;
        failed: { postingId: number; error: string }[];
        rejectedReasons: number;
        unknownResumeLabels: string[];
        remaining: number;
      };
  inbox: InboxStats | { skipped: string } | { failed: string };
  followThrough: { outreach: number; followUps: number } | { failed: string };
  digest: DigestStats;
};

export type RunResult = { runId: number; status: RunStatus; stats: RunStats; usage: TokenUsage; error?: string };

export async function runWorker(opts: WorkerOptions): Promise<RunResult> {
  const { db } = opts;
  const log = opts.log ?? (() => {});
  const [run] = await db.insert(runs).values({}).returning({ id: runs.id });
  const runId = run!.id;
  const stats: RunStats = {
    discovery: { skipped: "not started" },
    sources: {},
    sourceErrors: [],
    ranking: { skipped: "not started" },
    scoring: { skipped: "not started" },
    inbox: { skipped: "not started" },
    followThrough: { outreach: 0, followUps: 0 },
    digest: { skipped: "not started" },
  };
  let usage = zeroUsage();
  let error: string | undefined;

  try {
    // 0. Discover new startup job boards (YC). A failure here doesn't stop the run.
    if (!opts.discovery) {
      stats.discovery = { skipped: "discovery off" };
    } else {
      try {
        const d = await discoverYc(db, { config: opts.discovery, fetchFn: opts.fetchFn, log });
        stats.discovery = d;
        if (d.checked) {
          log(
            `YC discovery: checked ${d.checked}, found ${d.found} boards (${d.added.length} new)` +
              (d.errors.length ? `, ${d.errors.length} errors (retried tomorrow)` : "") +
              (d.backlog ? `; ${d.backlog} companies left for later runs` : ""),
          );
        }
      } catch (err) {
        stats.discovery = { failed: (err as Error).message };
        log(`YC discovery failed: ${(err as Error).message}`);
      }
    }

    // 1. Ingest
    const enabled = (await db.select().from(sources).where(eq(sources.enabled, true))).filter(
      (s) => !opts.enabledSourceTypes || opts.enabledSourceTypes.includes(s.type),
    );
    if (enabled.length === 0) log("No enabled sources. Add one to sources.yaml and run pnpm db:seed.");
    for (const source of enabled) {
      try {
        const fetched = await fetchSource(source, opts.fetchFn);
        const ingest = await ingestPostings(db, source.id, fetched.postings);
        await db.update(sources).set({ lastFetchedAt: sql`now()` }).where(eq(sources.id, source.id));
        stats.sources[source.name] = { ...ingest, invalid: fetched.invalid.length };
        log(
          `${source.name}: ${ingest.fetched} fetched, ${ingest.new} new, ${ingest.updated} updated, ${ingest.duplicates} duplicates` +
            (fetched.invalid.length ? `, ${fetched.invalid.length} invalid (skipped)` : ""),
        );
      } catch (err) {
        stats.sourceErrors.push({ source: source.name, error: (err as Error).message });
        log(`${source.name}: failed: ${(err as Error).message}`);
      }
    }

    // 2. Rank locally (free)
    if (!opts.embedder) {
      stats.ranking = { skipped: "ranking disabled" };
    } else {
      stats.ranking = await rankNewPostings(db, runId, opts.embedder, log);
    }

    // 3. Claude scores the best-ranked postings
    if (!opts.createMessage || opts.maxToScore === 0) {
      stats.scoring = { skipped: "Claude scoring off (set SCORING_MAX_PER_RUN above 0 to turn it on)" };
    } else if (!opts.embedder) {
      stats.scoring = { skipped: "Claude scoring needs local ranking to pick postings" };
    } else {
      const result = await scoreNewPostings(db, runId, opts, opts.createMessage, log);
      stats.scoring = result.stats;
      usage = result.usage;
      error = result.abort;
    }

    // 4. Inbox: replies to your applications move them along and stop follow-ups. Read only.
    if (!opts.inbox) {
      stats.inbox = { skipped: "inbox watcher off" };
    } else {
      try {
        stats.inbox = await watchInbox(db, opts.inbox.reader, { classifier: opts.inbox.classifier, log });
        const i = stats.inbox;
        if ("matched" in i) {
          log(
            `Inbox: ${i.matched} new email${i.matched === 1 ? "" : "s"} about your applications` +
              (i.drafted ? `, ${i.drafted} repl${i.drafted === 1 ? "y" : "ies"} drafted for your Outbox` : ""),
          );
        }
      } catch (err) {
        stats.inbox = { failed: (err as Error).message };
        log(`Inbox watcher failed: ${(err as Error).message}`);
      }
    }

    // 5. Follow-through: outreach and follow-up drafts for your Outbox. Nothing is sent here.
    try {
      stats.followThrough = await scheduleFollowUps(db);
      const f = stats.followThrough;
      if (f.outreach || f.followUps) log(`Follow-through: drafted ${f.outreach} outreach and ${f.followUps} follow-up emails for your Outbox`);
    } catch (err) {
      stats.followThrough = { failed: (err as Error).message };
      log(`Follow-through failed: ${(err as Error).message}`);
    }

    // 6. Morning digest to yourself. Sent even after problems, with a note about them.
    if (!opts.digest) {
      stats.digest = { skipped: "digest off" };
    } else {
      const problems = [
        ...("failed" in stats.discovery && typeof stats.discovery.failed === "string"
          ? [`YC discovery failed: ${stats.discovery.failed}`]
          : []),
        ...("failed" in stats.inbox && typeof stats.inbox.failed === "string" ? [`inbox watcher failed: ${stats.inbox.failed}`] : []),
        ...stats.sourceErrors.map((e) => `couldn't fetch ${e.source}: ${e.error}`),
        ...("failed" in stats.ranking && stats.ranking.failed.length ? [`${stats.ranking.failed.length} postings failed to rank`] : []),
        ...(error ? [`Claude scoring stopped: ${error}`] : []),
      ];
      const digest = await sendDigest(db, { runId, ...opts.digest, problems });
      stats.digest = digest;
      if ("status" in digest) {
        log(
          digest.status === "sent"
            ? `Digest sent to ${digest.recipient}: ${digest.included} of ${digest.matches} new matches`
            : `Digest failed: ${digest.error}`,
        );
      }
    }
  } catch (err) {
    error = (err as Error).message;
    throw err;
  } finally {
    const status = runStatus(stats, error, opts);
    await db
      .update(runs)
      .set({ status, stats, error: error ?? null, finishedAt: sql`now()`, ...usage })
      .where(eq(runs.id, runId));
  }

  return { runId, status: runStatus(stats, error, opts), stats, usage, error };
}

function runStatus(stats: RunStats, error: string | undefined, opts: WorkerOptions): RunStatus {
  if (error) return "failed";
  const anySourceOk = Object.keys(stats.sources).length > 0;
  if (stats.sourceErrors.length && !anySourceOk) return "failed";
  const failedScores =
    ("failed" in stats.scoring ? stats.scoring.failed.length : 0) +
    ("failed" in stats.ranking ? stats.ranking.failed.length : 0);
  const invalidJobs = Object.values(stats.sources).some((s) => s.invalid > 0);
  const skippedForMissingProfile =
    "skipped" in stats.ranking && stats.ranking.skipped === "no profile facts" && !!opts.embedder;
  const digestFailed = "status" in stats.digest && stats.digest.status === "failed";
  const discoveryFailed = "failed" in stats.discovery || "failed" in stats.followThrough || "failed" in stats.inbox;
  return stats.sourceErrors.length || failedScores || invalidJobs || skippedForMissingProfile || digestFailed || discoveryFailed
    ? "partial"
    : "succeeded";
}

type LoadedProfile = ProfileForScoring & RankerProfile & { resumeIds: Map<string, number> };

async function loadProfile(db: Db): Promise<LoadedProfile> {
  const rows = await db
    .select({ key: profileFacts.key, kind: profileFacts.kind, content: profileFacts.content, metadata: profileFacts.metadata })
    .from(profileFacts)
    .orderBy(profileFacts.key);
  const resumes = await db.select().from(resumeVersions).orderBy(resumeVersions.label);
  const prefRow = rows.find((r) => r.key === PREFERENCES_FACT_KEY);
  const parsed = PreferencesSchema.safeParse(prefRow?.metadata ?? {});
  return {
    facts: rows.map(({ key, kind, content }) => ({ key, kind, content })),
    preferences: parsed.success ? parsed.data : PreferencesSchema.parse({}),
    resumes: resumes.map((r) => ({ label: r.label, notes: r.notes, isDefault: r.isDefault })),
    resumeIds: new Map(resumes.map((r) => [r.label, r.id])),
  };
}

/** Identifies a ranking: same profile, ranker version and model means no need to re-rank. */
function rankerHash(profile: LoadedProfile, model: string): string {
  return createHash("sha256").update(`${profileHash(profile)}|${RANKER_VERSION}|${model}`).digest("hex");
}

/**
 * Ranks every non-duplicate posting that has no local rank for the current profile,
 * so editing profile.yaml re-ranks everything on the next run. Free, so no cap.
 */
async function rankNewPostings(
  db: Db,
  runId: number,
  embedder: Embedder,
  log: (line: string) => void,
): Promise<RunStats["ranking"]> {
  const profile = await loadProfile(db);
  if (profile.facts.length === 0) {
    log("Ranking skipped: no profile facts. Copy profile.example.yaml to profile.yaml and run pnpm db:seed.");
    return { skipped: "no profile facts" };
  }
  const model = `${LOCAL_MODEL_PREFIX}${embedder.model}`;
  const hash = rankerHash(profile, embedder.model);

  const live = and(isNull(postings.duplicateOfId), eq(sources.enabled, true));
  const corpus = await db
    .select({ text: postings.descriptionText })
    .from(postings)
    .innerJoin(sources, eq(postings.sourceId, sources.id))
    .where(live);
  const candidates = await db
    .select({
      id: postings.id,
      title: postings.title,
      company: postings.company,
      location: postings.location,
      descriptionText: postings.descriptionText,
    })
    .from(postings)
    .innerJoin(sources, eq(postings.sourceId, sources.id))
    .leftJoin(
      scores,
      and(eq(scores.postingId, postings.id), eq(scores.promptVersion, RANKER_VERSION), eq(scores.profileHash, hash)),
    )
    .where(and(live, isNull(scores.id)))
    .orderBy(desc(postings.firstSeenAt), desc(postings.id));

  const stats = { version: RANKER_VERSION, model, candidates: candidates.length, ranked: 0, failed: [] as { postingId: number; error: string }[] };
  if (!candidates.length) return stats;
  log(`Ranking ${candidates.length} postings locally with ${embedder.model} (${RANKER_VERSION})`);

  const ctx = await prepareRanker(embedder, profile, corpus.map((c) => c.text));
  const started = Date.now();
  for (const posting of candidates) {
    try {
      const r = await rankPosting(ctx, posting);
      await db
        .insert(scores)
        .values({
          postingId: posting.id,
          runId,
          model,
          promptVersion: RANKER_VERSION,
          profileHash: hash,
          overall: r.overall,
          subScores: r.subScores,
          reasons: r.reasons,
          employmentType: r.employmentType,
          recommendedResumeVersionId: r.recommendedResumeLabel ? (profile.resumeIds.get(r.recommendedResumeLabel) ?? null) : null,
          summary: r.summary,
          costUsd: 0,
        })
        .onConflictDoNothing();
      stats.ranked++;
    } catch (err) {
      stats.failed.push({ postingId: posting.id, error: (err as Error).message });
      log(`  ✗ ${posting.title}: ${(err as Error).message}`);
    }
    if (stats.ranked % 100 === 0 && stats.ranked) log(`  ${stats.ranked}/${candidates.length} ranked`);
  }
  log(`Ranked ${stats.ranked} postings in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return stats;
}

async function scoreNewPostings(
  db: Db,
  runId: number,
  opts: WorkerOptions,
  createMessage: CreateMessage,
  log: (line: string) => void,
): Promise<{ stats: RunStats["scoring"]; usage: TokenUsage; abort?: string }> {
  const profile = await loadProfile(db);
  if (profile.facts.length === 0) {
    log("Scoring skipped: no profile facts. Copy profile.example.yaml to profile.yaml and run pnpm db:seed.");
    return { stats: { skipped: "no profile facts" }, usage: zeroUsage() };
  }

  const prompt = loadPrompt();
  const systemPrompt = renderSystemPrompt(prompt, profile);
  const hash = profileHash(profile);
  const factKeys = new Set(profile.facts.map((f) => f.key));

  // Postings Claude has never scored, best local rank first. Duplicates are skipped; their original carries the score.
  const claudeScores = db
    .select({ postingId: scores.postingId })
    .from(scores)
    .where(notLike(scores.model, `${LOCAL_MODEL_PREFIX}%`))
    .as("claude_scores");
  const rank = db
    .select({ postingId: scores.postingId, overall: sql<number>`max(${scores.overall})`.as("rank_overall") })
    .from(scores)
    .where(and(eq(scores.promptVersion, RANKER_VERSION), eq(scores.profileHash, rankerHash(profile, opts.embedder!.model))))
    .groupBy(scores.postingId)
    .as("rank");
  const unscored = db
    .select({
      id: postings.id,
      title: postings.title,
      company: postings.company,
      location: postings.location,
      descriptionText: postings.descriptionText,
    })
    .from(postings)
    .innerJoin(sources, and(eq(postings.sourceId, sources.id), eq(sources.enabled, true)))
    .innerJoin(rank, eq(rank.postingId, postings.id))
    .leftJoin(claudeScores, eq(claudeScores.postingId, postings.id))
    .where(and(isNull(postings.duplicateOfId), isNull(claudeScores.postingId)));
  const [{ count }] = (await db.select({ count: sql<number>`count(*)::int` }).from(unscored.as("u"))) as [
    { count: number },
  ];
  const batch = await unscored.orderBy(desc(rank.overall), desc(postings.firstSeenAt)).limit(opts.maxToScore);

  const stats = {
    promptVersion: prompt.version,
    model: opts.scoring.model,
    candidates: count,
    attempted: 0,
    scored: 0,
    failed: [] as { postingId: number; error: string }[],
    rejectedReasons: 0,
    unknownResumeLabels: [] as string[],
    remaining: count,
  };
  let usage = zeroUsage();
  let abort: string | undefined;
  log(`Claude scoring the top ${batch.length} of ${count} ranked postings with ${opts.scoring.model} (${prompt.version})`);

  await forEachConcurrent(batch, opts.concurrency, async (posting) => {
    if (abort) return;
    stats.attempted++;
    let outcome: Awaited<ReturnType<typeof scorePosting>>;
    try {
      outcome = await scorePosting({ createMessage, config: opts.scoring, systemPrompt, posting, factKeys });
    } catch (err) {
      if (err instanceof ScoringAbortError) {
        abort = err.message;
        return;
      }
      outcome = { ok: false as const, error: (err as Error).message, usage: zeroUsage() };
    }
    usage = addUsage(usage, outcome.usage);

    if (!outcome.ok) {
      stats.failed.push({ postingId: posting.id, error: outcome.error });
      log(`  ✗ ${posting.title}: ${outcome.error}`);
      return;
    }
    const label = outcome.input.recommended_resume_label;
    const resumeId = label ? profile.resumeIds.get(label) : undefined;
    if (label && resumeId === undefined && !stats.unknownResumeLabels.includes(label)) {
      stats.unknownResumeLabels.push(label);
    }
    await db
      .insert(scores)
      .values({
        postingId: posting.id,
        runId,
        model: outcome.model,
        promptVersion: prompt.version,
        profileHash: hash,
        overall: outcome.input.overall,
        subScores: outcome.input.sub_scores,
        reasons: outcome.reasons,
        rejectedReasons: outcome.rejected,
        employmentType: outcome.input.employment_type,
        recommendedResumeVersionId: resumeId ?? null,
        summary: outcome.input.summary,
        ...outcome.usage,
      })
      .onConflictDoNothing();
    stats.scored++;
    stats.rejectedReasons += outcome.rejected.length;
    log(`  ✓ ${outcome.input.overall.toString().padStart(3)}  ${posting.title}`);
  });

  stats.remaining = count - stats.scored;
  return { stats, usage, abort };
}

