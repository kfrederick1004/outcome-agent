import {
  postings,
  profileFacts,
  resumeVersions,
  runs,
  scores,
  sources,
  type Db,
  type RunStatus,
} from "@outcome/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { ingestPostings, type IngestStats } from "./ingest";
import { addUsage, zeroUsage, type TokenUsage } from "./scoring/pricing";
import { loadPrompt, profileHash, renderSystemPrompt, type ProfileForScoring } from "./scoring/prompt";
import { ScoringAbortError, scorePosting, type CreateMessage, type ScoringConfig } from "./scoring/score";
import { fetchSource } from "./sources";
import type { FetchFn } from "./sources/types";

export type WorkerOptions = {
  db: Db;
  fetchFn?: FetchFn;
  /** Omit to skip scoring (ingest only). */
  createMessage?: CreateMessage;
  scoring: ScoringConfig;
  concurrency: number;
  /** Most postings to score in one run, to bound cost. */
  maxToScore: number;
  log?: (line: string) => void;
};

export type RunStats = {
  sources: Record<string, IngestStats & { invalid: number }>;
  sourceErrors: { source: string; error: string }[];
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
};

export type RunResult = { runId: number; status: RunStatus; stats: RunStats; usage: TokenUsage; error?: string };

export async function runWorker(opts: WorkerOptions): Promise<RunResult> {
  const { db } = opts;
  const log = opts.log ?? (() => {});
  const [run] = await db.insert(runs).values({}).returning({ id: runs.id });
  const runId = run!.id;
  const stats: RunStats = { sources: {}, sourceErrors: [], scoring: { skipped: "not started" } };
  let usage = zeroUsage();
  let error: string | undefined;

  try {
    // 1. Ingest
    const enabled = await db.select().from(sources).where(eq(sources.enabled, true));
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

    // 2. Score
    if (!opts.createMessage) {
      stats.scoring = { skipped: "scoring disabled" };
    } else {
      const result = await scoreNewPostings(db, runId, opts, opts.createMessage, log);
      stats.scoring = result.stats;
      usage = result.usage;
      error = result.abort;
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
  const failedScores = "failed" in stats.scoring ? stats.scoring.failed.length : 0;
  const invalidJobs = Object.values(stats.sources).some((s) => s.invalid > 0);
  const skippedForMissingProfile = "skipped" in stats.scoring && !!opts.createMessage;
  return stats.sourceErrors.length || failedScores || invalidJobs || skippedForMissingProfile ? "partial" : "succeeded";
}

async function loadProfile(db: Db): Promise<ProfileForScoring & { resumeIds: Map<string, number> }> {
  const facts = await db
    .select({ key: profileFacts.key, kind: profileFacts.kind, content: profileFacts.content })
    .from(profileFacts)
    .orderBy(profileFacts.key);
  const resumes = await db.select().from(resumeVersions).orderBy(resumeVersions.label);
  return {
    facts,
    resumes: resumes.map((r) => ({ label: r.label, notes: r.notes, isDefault: r.isDefault })),
    resumeIds: new Map(resumes.map((r) => [r.label, r.id])),
  };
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

  // "New" = never scored. Duplicates are skipped; their original carries the score.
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
    .leftJoin(scores, eq(scores.postingId, postings.id))
    .where(and(isNull(postings.duplicateOfId), isNull(scores.id)));
  const [{ count }] = (await db.select({ count: sql<number>`count(*)::int` }).from(unscored.as("u"))) as [
    { count: number },
  ];
  const batch = await unscored.orderBy(desc(postings.firstSeenAt), desc(postings.id)).limit(opts.maxToScore);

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
  log(`Scoring ${batch.length} of ${count} unscored postings with ${opts.scoring.model} (${prompt.version})`);

  await forEachConcurrent(batch, opts.concurrency, async (posting) => {
    if (abort) return;
    stats.attempted++;
    let outcome;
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

async function forEachConcurrent<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
