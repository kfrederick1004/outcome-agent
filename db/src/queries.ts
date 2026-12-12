import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { loadRootEnv, type Db } from "./client";
import { LOCAL_MODEL_PREFIX, postings, resumeVersions, scores, sources, type SourceType } from "./schema";

export type TodayItem = {
  postingId: number;
  title: string;
  company: string;
  location: string | null;
  url: string;
  /** Where the posting came from, for attribution ("via Remotive"). */
  sourceType: SourceType;
  firstSeenAt: Date;
  /** When the company posted it (the board's publish date), or when we first saw it if the board doesn't say. */
  postedAt: Date;
  score: typeof scores.$inferSelect;
  recommendedResume: string | null;
  /** Locations of postings marked as duplicates of this one. */
  alsoPostedIn: string[];
};

export const DEFAULT_MATCH_THRESHOLD = 60;
export const DEFAULT_MAX_AGE_HOURS = 24;
export const DEFAULT_DAILY_LIMIT = 20;

/** MATCH_REQUIRE_PAY from the environment: true to leave out postings that don't state pay. */
export function readRequirePay(env?: NodeJS.ProcessEnv): boolean {
  if (!env) {
    loadRootEnv();
    env = process.env;
  }
  const raw = env.MATCH_REQUIRE_PAY?.trim().toLowerCase();
  if (!raw) return false;
  if (["true", "on", "yes", "1"].includes(raw)) return true;
  if (["false", "off", "no", "0"].includes(raw)) return false;
  throw new Error(`MATCH_REQUIRE_PAY must be true or false, not "${raw}"`);
}

/** MATCH_DAILY_LIMIT from the environment: the most matches shown on Today and sent in one digest, best first. */
export function readDailyLimit(env?: NodeJS.ProcessEnv): number {
  if (!env) {
    loadRootEnv();
    env = process.env;
  }
  const raw = env.MATCH_DAILY_LIMIT?.trim();
  if (!raw) return DEFAULT_DAILY_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`MATCH_DAILY_LIMIT must be a whole number, 1 or more, not "${raw}"`);
  return n;
}

/** MATCH_MAX_AGE_HOURS from the environment: how recently a posting must have been posted to be shown as new. */
export function readMaxAgeHours(env?: NodeJS.ProcessEnv): number {
  if (!env) {
    loadRootEnv();
    env = process.env;
  }
  const raw = env.MATCH_MAX_AGE_HOURS?.trim();
  if (!raw) return DEFAULT_MAX_AGE_HOURS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`MATCH_MAX_AGE_HOURS must be a whole number of hours, 1 or more, not "${raw}"`);
  return n;
}

/** The posting's own publish date, else the first time we saw it. */
const postedAtSql = sql`coalesce(${postings.firstPublishedAt}, ${postings.firstSeenAt})`;

/** MATCH_THRESHOLD from the environment: the overall score a posting needs to count as a match. */
export function readMatchThreshold(env?: NodeJS.ProcessEnv): number {
  if (!env) {
    loadRootEnv();
    env = process.env;
  }
  const raw = env.MATCH_THRESHOLD?.trim();
  if (!raw) return DEFAULT_MATCH_THRESHOLD;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 100) {
    throw new Error(`MATCH_THRESHOLD must be a whole number from 0 to 100, not "${raw}"`);
  }
  return n;
}

/**
 * Scored, non-duplicate postings, best first. By default only postings posted in the last
 * `maxAgeHours` (24), by the board's own publish date; pass `all: true` for everything, and
 * `minScore` to keep only matches.
 * Uses the newest Claude score per posting, or the newest local rank when Claude hasn't scored it.
 */
export async function listTodayPostings(
  db: Db,
  opts: { all?: boolean; now?: Date; minScore?: number; maxAgeHours?: number; requirePay?: boolean } = {},
): Promise<TodayItem[]> {
  const since = new Date((opts.now ?? new Date()).getTime() - (opts.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS) * 60 * 60 * 1000);
  const rows = await db
    .select({ posting: postings, score: scores, resumeLabel: resumeVersions.label, sourceType: sources.type })
    .from(scores)
    .innerJoin(postings, eq(scores.postingId, postings.id))
    .innerJoin(sources, eq(postings.sourceId, sources.id))
    .leftJoin(resumeVersions, eq(scores.recommendedResumeVersionId, resumeVersions.id))
    .where(opts.all ? undefined : gte(postedAtSql, since))
    .orderBy(desc(scores.createdAt));

  const isLocal = (r: (typeof rows)[number]) => r.score.model.startsWith(LOCAL_MODEL_PREFIX);
  const latest = new Map<number, (typeof rows)[number]>();
  for (const row of rows) {
    const current = latest.get(row.posting.id);
    // Rows are newest first, so the first row wins unless a Claude score turns up after a local one.
    if (!current || (isLocal(current) && !isLocal(row))) latest.set(row.posting.id, row);
  }

  const ids = [...latest.keys()];
  const dupes = ids.length
    ? await db
        .select({ of: postings.duplicateOfId, location: postings.location })
        .from(postings)
        .where(and(isNotNull(postings.duplicateOfId), inArray(postings.duplicateOfId, ids)))
    : [];

  return [...latest.values()]
    .map(({ posting, score, resumeLabel, sourceType }) => ({
      postingId: posting.id,
      title: posting.title,
      company: posting.company,
      location: posting.location,
      url: posting.url,
      sourceType,
      firstSeenAt: posting.firstSeenAt,
      postedAt: posting.firstPublishedAt ?? posting.firstSeenAt,
      score,
      recommendedResume: resumeLabel,
      alsoPostedIn: dupes
        .filter((d) => d.of === posting.id && d.location)
        .map((d) => d.location as string),
    }))
    .filter((item) => opts.minScore === undefined || item.score.overall >= opts.minScore)
    // The pay sub-score is null when the posting states no pay.
    .filter((item) => !opts.requirePay || item.score.subScores.pay !== null)
    .sort((a, b) => b.score.overall - a.score.overall);
}
