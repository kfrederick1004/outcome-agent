import { and, desc, eq, gte, inArray, isNotNull } from "drizzle-orm";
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
  score: typeof scores.$inferSelect;
  recommendedResume: string | null;
  /** Locations of postings marked as duplicates of this one. */
  alsoPostedIn: string[];
};

export const DEFAULT_MATCH_THRESHOLD = 60;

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
 * Scored, non-duplicate postings, best first. By default only postings first seen in the
 * last 24 hours; pass `all: true` for everything, and `minScore` to keep only matches.
 * Uses the newest Claude score per posting, or the newest local rank when Claude hasn't scored it.
 */
export async function listTodayPostings(
  db: Db,
  opts: { all?: boolean; now?: Date; minScore?: number } = {},
): Promise<TodayItem[]> {
  const since = new Date((opts.now ?? new Date()).getTime() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ posting: postings, score: scores, resumeLabel: resumeVersions.label, sourceType: sources.type })
    .from(scores)
    .innerJoin(postings, eq(scores.postingId, postings.id))
    .innerJoin(sources, eq(postings.sourceId, sources.id))
    .leftJoin(resumeVersions, eq(scores.recommendedResumeVersionId, resumeVersions.id))
    .where(opts.all ? undefined : gte(postings.firstSeenAt, since))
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
      score,
      recommendedResume: resumeLabel,
      alsoPostedIn: dupes
        .filter((d) => d.of === posting.id && d.location)
        .map((d) => d.location as string),
    }))
    .filter((item) => opts.minScore === undefined || item.score.overall >= opts.minScore)
    .sort((a, b) => b.score.overall - a.score.overall);
}
