import { postings, sources, type Db } from "@outcome/db";
import { createTestDb } from "@outcome/db/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contentHash, ingestPostings } from "../src/ingest";
import { parseGreenhouseBoard } from "../src/sources/greenhouse";
import { greenhouseFixture } from "./helpers";

const fixturePostings = () => parseGreenhouseBoard(greenhouseFixture(), "anthropic").postings;

describe("ingestPostings", () => {
  let db: Db;
  let close: () => Promise<void>;
  let sourceId: number;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    [{ id: sourceId }] = (await db
      .insert(sources)
      .values({ type: "greenhouse", name: "anthropic", config: { boardToken: "anthropic" } })
      .returning({ id: sources.id })) as [{ id: number }];
  });
  afterEach(() => close());

  it("stores new postings and marks same-content reposts as duplicates", async () => {
    const stats = await ingestPostings(db, sourceId, fixturePostings());
    expect(stats).toEqual({ fetched: 7, new: 7, updated: 0, unchanged: 0, duplicates: 1 });

    const rows = await db.select().from(postings);
    const economist = rows.filter((r) => r.title.startsWith("Regional Research Economist"));
    expect(economist.map((r) => r.location).sort()).toEqual(["Bangalore, India", "Sydney, Australia"]);
    const [original, dupe] = economist.sort((a, b) => a.id - b.id);
    expect(original!.duplicateOfId).toBeNull();
    expect(dupe!.duplicateOfId).toBe(original!.id);
  });

  it("keeps postings apart when the text differs in substance (USD vs GBP pay)", async () => {
    await ingestPostings(db, sourceId, fixturePostings());
    const bizTech = await db
      .select()
      .from(postings)
      .where(eq(postings.title, "Software Engineer, Business Technology"));
    expect(bizTech).toHaveLength(2);
    expect(bizTech.every((r) => r.duplicateOfId === null)).toBe(true);
    expect(bizTech[0]!.contentHash).not.toBe(bizTech[1]!.contentHash);
  });

  it("is idempotent on re-ingest", async () => {
    await ingestPostings(db, sourceId, fixturePostings());
    const before = await db.select().from(postings);
    const stats = await ingestPostings(db, sourceId, fixturePostings());

    expect(stats).toEqual({ fetched: 7, new: 0, updated: 0, unchanged: 7, duplicates: 0 });
    const after = await db.select().from(postings);
    expect(after).toHaveLength(7);
    for (const row of after) {
      const old = before.find((b) => b.id === row.id)!;
      expect(row.contentHash).toBe(old.contentHash);
      expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(old.lastSeenAt.getTime());
    }
  });

  it("updates a posting whose content changed", async () => {
    await ingestPostings(db, sourceId, fixturePostings());
    const changed = fixturePostings().map((p) =>
      p.externalId === "5134895008" ? { ...p, descriptionText: `${p.descriptionText}\nNew line added.` } : p,
    );
    const stats = await ingestPostings(db, sourceId, changed);
    expect(stats).toMatchObject({ new: 0, updated: 1, unchanged: 6 });

    const [row] = await db.select().from(postings).where(eq(postings.externalId, "5134895008"));
    expect(row!.descriptionText).toMatch(/New line added\.$/);
    expect(row!.contentChangedAt).toBeInstanceOf(Date);
  });

  it("hashes ignoring case, spacing and quote style", () => {
    const base = { company: "Acme", title: "Engineer", descriptionText: "We’re hiring.\nApply now" };
    expect(contentHash(base)).toBe(
      contentHash({ company: "ACME ", title: "engineer", descriptionText: "We're   hiring. Apply now" }),
    );
    expect(contentHash(base)).not.toBe(contentHash({ ...base, title: "Senior Engineer" }));
  });
});
