import { and, eq, notInArray, sql } from "drizzle-orm";
import type { Db } from "./client";
import { APPLICANT_SETTINGS_KEY, PREFERENCES_FACT_KEY, renderPreferences, sourceConfig, type ProfileFile, type SourcesFile } from "./profile-file";
import { profileFacts, resumeVersions, settings, sources } from "./schema";

export type SeedResult = { facts: number; factsRemoved: number; resumeVersions: number; sources: number };

/**
 * Makes the database match profile.yaml and sources.yaml: upserts facts and resume
 * versions by key/label and removes facts no longer in the file. Resume versions are
 * not deleted, because scores may point at them. Sources are upserted, never deleted.
 */
export async function seed(db: Db, profile: ProfileFile, sourceFile?: SourcesFile): Promise<SeedResult> {
  const facts = [...profile.facts];
  if (profile.preferences) {
    facts.push({
      key: PREFERENCES_FACT_KEY,
      kind: "preference",
      content: renderPreferences(profile.preferences),
      metadata: profile.preferences,
    });
  }
  return db.transaction(async (tx) => {
    for (const fact of facts) {
      await tx
        .insert(profileFacts)
        .values({ key: fact.key, kind: fact.kind, content: fact.content, metadata: fact.metadata ?? {} })
        .onConflictDoUpdate({
          target: profileFacts.key,
          set: { kind: fact.kind, content: fact.content, metadata: fact.metadata ?? {}, updatedAt: sql`now()` },
        });
    }
    const removed = await tx
      .delete(profileFacts)
      .where(notInArray(profileFacts.key, facts.map((f) => f.key)))
      .returning({ id: profileFacts.id });

    // Contact details for application forms live in settings, never in facts.
    if (profile.applicant) {
      await tx
        .insert(settings)
        .values({ key: APPLICANT_SETTINGS_KEY, value: profile.applicant })
        .onConflictDoUpdate({ target: settings.key, set: { value: profile.applicant, updatedAt: sql`now()` } });
    } else {
      await tx.delete(settings).where(eq(settings.key, APPLICANT_SETTINGS_KEY));
    }

    if (profile.resume_versions.some((r) => r.default)) {
      await tx.update(resumeVersions).set({ isDefault: false });
    }
    for (const r of profile.resume_versions) {
      const values = { filePath: r.file ?? null, notes: r.notes ?? null, isDefault: r.default ?? false };
      await tx
        .insert(resumeVersions)
        .values({ label: r.label, ...values })
        .onConflictDoUpdate({ target: resumeVersions.label, set: { ...values, updatedAt: sql`now()` } });
    }

    for (const s of sourceFile?.sources ?? []) {
      const config = sourceConfig(s);
      const [existing] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.type, s.type), eq(sources.name, s.name)));
      if (existing) {
        await tx.update(sources).set({ config, enabled: s.enabled, origin: "config" }).where(eq(sources.id, existing.id));
      } else {
        await tx.insert(sources).values({ type: s.type, name: s.name, config, enabled: s.enabled });
      }
    }

    return {
      facts: facts.length,
      factsRemoved: removed.length,
      resumeVersions: profile.resume_versions.length,
      sources: sourceFile?.sources.length ?? 0,
    };
  });
}
