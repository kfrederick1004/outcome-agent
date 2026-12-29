import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FileValidationError,
  ProfileFileSchema,
  SourcesFileSchema,
  parseYamlFile,
  profileFacts,
  resumeVersions,
  seed,
  sources,
  type Db,
} from "../src/index";
import { createTestDb } from "../src/testing";

const examplePath = fileURLToPath(new URL("../../profile.example.yaml", import.meta.url));
const sourcesPath = fileURLToPath(new URL("../../sources.yaml", import.meta.url));
const exampleProfile = () => parseYamlFile(examplePath, readFileSync(examplePath, "utf8"), ProfileFileSchema);

describe("profile file validation", () => {
  it("accepts profile.example.yaml and sources.yaml", () => {
    const profile = exampleProfile();
    expect(profile.facts.length).toBeGreaterThan(5);
    expect(profile.resume_versions.filter((r) => r.default)).toHaveLength(1);
    const s = parseYamlFile(sourcesPath, readFileSync(sourcesPath, "utf8"), SourcesFileSchema);
    expect(s.sources).toContainEqual(expect.objectContaining({ type: "greenhouse", board_token: "anthropic", enabled: true }));
  });

  it("reports each problem with its path", () => {
    const bad = `
facts:
  - key: Bad Key
    kind: hobby
    content: ""
`;
    let error: unknown;
    try {
      parseYamlFile("profile.yaml", bad, ProfileFileSchema);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(FileValidationError);
    const message = (error as Error).message;
    expect(message).toContain("facts.0.key");
    expect(message).toContain("facts.0.kind");
    expect(message).toContain("facts.0.content");
  });

  it("rejects duplicate fact keys and more than one default resume", () => {
    const dupes = `
facts:
  - { key: dup, kind: skill, content: a }
  - { key: dup, kind: skill, content: b }
resume_versions:
  - { label: one, default: true }
  - { label: two, default: true }
`;
    expect(() => parseYamlFile("profile.yaml", dupes, ProfileFileSchema)).toThrow(
      /duplicate fact key "dup"[\s\S]*only one resume version can be default/,
    );
  });

  it("rejects unknown fields so typos are caught", () => {
    expect(() =>
      parseYamlFile("profile.yaml", "facts:\n  - key: a\n    kind: skill\n    contnet: x\n", ProfileFileSchema),
    ).toThrow(/contnet|content/);
  });

  it("reserves the preferences fact key and validates the preferences section", () => {
    expect(() =>
      parseYamlFile("profile.yaml", "facts:\n  - key: preferences\n    kind: preference\n    content: x\n", ProfileFileSchema),
    ).toThrow(/reserved/);
    expect(() =>
      parseYamlFile(
        "profile.yaml",
        "preferences:\n  seniority: [wizard]\n  min_base_pay_usd: lots\nfacts:\n  - key: a\n    kind: skill\n    content: x\n",
        ProfileFileSchema,
      ),
    ).toThrow(/preferences\.seniority\.0[\s\S]*preferences\.min_base_pay_usd/);
  });

  it("reports YAML syntax errors", () => {
    expect(() => parseYamlFile("profile.yaml", "facts: [\n", ProfileFileSchema)).toThrow(/YAML syntax/);
  });
});

describe("seed", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(() => close());

  it("loads facts, resume versions and sources, and is idempotent", async () => {
    const profile = exampleProfile();
    const s = SourcesFileSchema.parse({ sources: [{ type: "greenhouse", name: "acme", board_token: "acme" }] });

    await seed(db, profile, s);
    const second = await seed(db, profile, s);

    // +1: the preferences: section is stored as a "preferences" fact.
    expect(second).toEqual({
      facts: profile.facts.length + 1,
      factsRemoved: 0,
      resumeVersions: profile.resume_versions.length,
      sources: 1,
    });
    expect(await db.select().from(profileFacts)).toHaveLength(profile.facts.length + 1);
    expect(await db.select().from(resumeVersions)).toHaveLength(profile.resume_versions.length);
    const [source] = await db.select().from(sources);
    expect(source).toMatchObject({ type: "greenhouse", name: "acme", config: { boardToken: "acme" } });
  });

  it("updates changed facts and removes facts dropped from the file", async () => {
    const profile = exampleProfile();
    await seed(db, profile);

    const [first, ...rest] = profile.facts;
    const edited = { ...profile, facts: [{ ...first!, content: "Edited summary" }, ...rest.slice(1)] };
    const result = await seed(db, edited);

    expect(result.factsRemoved).toBe(1);
    const rows = await db.select().from(profileFacts);
    expect(rows).toHaveLength(profile.facts.length); // one removed, plus the preferences fact
    expect(rows.find((r) => r.key === first!.key)?.content).toBe("Edited summary");
  });

  it("stores preferences as a readable fact with the structure in metadata, and removes it when dropped", async () => {
    const profile = exampleProfile();
    await seed(db, profile);
    const [prefs] = await db.select().from(profileFacts).where(eq(profileFacts.key, "preferences"));
    expect(prefs).toMatchObject({ kind: "preference", metadata: { remote: true, min_base_pay_usd: 170000 } });
    expect(prefs!.content).toContain("Minimum base pay: $170,000 a year.");
    expect(prefs!.content).toContain("Seniority: senior or staff.");

    const { preferences: _, ...withoutPrefs } = profile;
    const result = await seed(db, withoutPrefs);
    expect(result.factsRemoved).toBe(1);
    expect(await db.select().from(profileFacts).where(eq(profileFacts.key, "preferences"))).toHaveLength(0);
  });

  it("keeps a single default resume version", async () => {
    const profile = exampleProfile();
    await seed(db, profile);
    const switched = {
      ...profile,
      resume_versions: profile.resume_versions.map((r, i) => ({ ...r, default: i === 1 })),
    };
    await seed(db, switched);
    const defaults = (await db.select().from(resumeVersions)).filter((r) => r.isDefault);
    expect(defaults.map((r) => r.label)).toEqual([profile.resume_versions[1]!.label]);
  });
});
