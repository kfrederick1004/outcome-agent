import { createHash } from "node:crypto";
import { LOCAL_MODEL_PREFIX, postings, scores, type Db } from "@outcome/db";
import { and, asc, eq, isNull, like, ne, sql } from "drizzle-orm";
import type { NormalizedPosting } from "./sources/types";
import { normalizeForMatch } from "./text";

/**
 * Content hash used for de-duplication: company + title + description, normalized.
 * Location is left out on purpose, because boards often post one role once per city
 * with identical text. Postings that differ in substance (for example pay in another
 * currency) hash differently and are kept apart.
 */
export function contentHash(p: Pick<NormalizedPosting, "company" | "title" | "descriptionText">): string {
  return createHash("sha256")
    .update([p.company, p.title, p.descriptionText].map(normalizeForMatch).join("\n\u0000\n"))
    .digest("hex");
}

export type IngestStats = {
  fetched: number;
  new: number;
  updated: number;
  unchanged: number;
  duplicates: number;
};

/**
 * Stores postings for one source. Re-ingesting is idempotent: a posting is matched by
 * (source, external id), its last-seen time is bumped, and its fields are rewritten only
 * when the content hash changes. A posting whose hash matches an earlier, non-duplicate
 * posting is stored with `duplicateOfId` set, and is not scored.
 */
export async function ingestPostings(db: Db, sourceId: number, items: NormalizedPosting[]): Promise<IngestStats> {
  const stats: IngestStats = { fetched: items.length, new: 0, updated: 0, unchanged: 0, duplicates: 0 };

  for (const item of items) {
    const hash = contentHash(item);
    const fields = {
      url: item.url,
      applyUrl: item.applyUrl ?? null,
      title: item.title,
      company: item.company,
      location: item.location,
      descriptionText: item.descriptionText,
      contentHash: hash,
      sourceUpdatedAt: item.sourceUpdatedAt,
      firstPublishedAt: item.firstPublishedAt,
      raw: item.raw,
    };

    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: postings.id, contentHash: postings.contentHash })
        .from(postings)
        .where(and(eq(postings.sourceId, sourceId), eq(postings.externalId, item.externalId)));

      if (existing && existing.contentHash === hash) {
        // applyUrl isn't part of the content hash; refresh it so older rows pick it up.
        await tx
          .update(postings)
          .set({ lastSeenAt: sql`now()`, applyUrl: fields.applyUrl })
          .where(eq(postings.id, existing.id));
        stats.unchanged++;
        return;
      }

      const original = await findOriginal(tx, hash, existing?.id);
      if (existing) {
        await tx
          .update(postings)
          .set({ ...fields, duplicateOfId: original ?? null, lastSeenAt: sql`now()`, contentChangedAt: sql`now()` })
          .where(eq(postings.id, existing.id));
        // The text changed, so its local ranking is stale: drop it and the next ranking pass redoes it (free).
        // Claude scores are kept: they cost money, and the review app can show contentChangedAt next to them.
        await tx
          .delete(scores)
          .where(and(eq(scores.postingId, existing.id), like(scores.model, `${LOCAL_MODEL_PREFIX}%`)));
        stats.updated++;
      } else {
        await tx.insert(postings).values({ ...fields, sourceId, externalId: item.externalId, duplicateOfId: original ?? null });
        stats.new++;
      }
      if (original) stats.duplicates++;
    });
  }
  return stats;
}

/** Oldest non-duplicate posting with this hash, other than `excludeId`. */
async function findOriginal(db: Db, hash: string, excludeId?: number): Promise<number | undefined> {
  const [row] = await db
    .select({ id: postings.id })
    .from(postings)
    .where(
      and(
        eq(postings.contentHash, hash),
        isNull(postings.duplicateOfId),
        excludeId === undefined ? undefined : ne(postings.id, excludeId),
      ),
    )
    .orderBy(asc(postings.id))
    .limit(1);
  return row?.id;
}
