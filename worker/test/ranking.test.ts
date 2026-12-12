import { readFileSync } from "node:fs";
import { PreferencesSchema, ProfileFileSchema, parseYamlFile, renderPreferences } from "@outcome/db";
import { describe, expect, it } from "vitest";
import { Bm25Index, tokenize } from "../src/ranking/bm25";
import {
  chunkPosting,
  detectEmploymentType,
  detectSeniority,
  detectWorkplace,
  matchLocation,
  parsePay,
  postingLines,
  remoteRegionLock,
  requirementChunks,
} from "../src/ranking/extract";
import { prepareRanker, rankPosting, type RankerProfile } from "../src/ranking/rank";
import { parseGreenhouseBoard } from "../src/sources/greenhouse";
import { normalizeForMatch } from "../src/text";
import { fakeEmbedder, fixturePath, greenhouseFixture } from "./helpers";

const chunks = (text: string) => chunkPosting(text);
const lines = (text: string) => postingLines(text);
const postings = () => parseGreenhouseBoard(greenhouseFixture(), "anthropic").postings;
const byId = (id: string) => postings().find((p) => p.externalId === id)!;

function exampleRankerProfile(): RankerProfile {
  const path = fixturePath("../profile.example.yaml");
  const file = parseYamlFile(path, readFileSync(path, "utf8"), ProfileFileSchema);
  return {
    facts: [
      ...file.facts,
      { key: "preferences", kind: "preference", content: renderPreferences(file.preferences!) },
    ],
    preferences: file.preferences!,
    resumes: file.resume_versions.map((r) => ({ label: r.label, notes: r.notes ?? null, isDefault: !!r.default })),
  };
}

describe("chunkPosting", () => {
  it("tags lines under qualification headings and drops bullet markers", () => {
    const c = chunks(
      [
        "About the team",
        "We build developer tools for data teams.",
        "You might be a good fit if you:",
        "- Have 6+ years of TypeScript experience",
        "- Have run Postgres in production",
        "Preferred qualifications",
        "- Experience with Kubernetes and Terraform",
        "Benefits",
        "- Generous parental leave policy",
      ].join("\n"),
    );
    expect(c.map((x) => [x.role, x.text])).toEqual([
      ["other", "We build developer tools for data teams."],
      ["requirement", "Have 6+ years of TypeScript experience"],
      ["requirement", "Have run Postgres in production"],
      ["bonus", "Experience with Kubernetes and Terraform"],
      ["other", "Generous parental leave policy"],
    ]);
    expect(requirementChunks(c).map((x) => x.role)).toEqual(["requirement", "requirement", "bonus"]);
  });

  it("falls back to bullets when there are no qualification headings", () => {
    const c = chunks("We are hiring.\nWhat you'll do\n- Own the billing API end to end\n- Mentor two engineers");
    expect(requirementChunks(c).map((x) => x.text)).toEqual(["Own the billing API end to end", "Mentor two engineers"]);
  });

  it("splits very long lines on sentences, and every chunk is quotable from the posting", () => {
    const sentence = "This sentence is padding that makes the line long enough to split. ";
    const text = `Intro\n${sentence.repeat(10).trim()}`;
    const c = chunks(text);
    expect(c.length).toBeGreaterThan(1);
    for (const x of c) {
      expect(x.text.length).toBeLessThanOrEqual(300);
      expect(normalizeForMatch(text)).toContain(normalizeForMatch(x.text));
    }
  });

  it("keeps every chunk of a real posting quotable", () => {
    for (const p of postings()) {
      for (const x of chunks(p.descriptionText)) {
        expect(normalizeForMatch(p.descriptionText)).toContain(normalizeForMatch(x.text));
      }
    }
  });
});

describe("parsePay", () => {
  const pay = (line: string) => parsePay(lines(`Compensation\n${line}`));

  it.each([
    ["$320,000 — $405,000 USD", { kind: "annual", low: 320000, high: 405000 }],
    ["Salary range: $150k - $185k", { kind: "annual", low: 150000, high: 185000 }],
    ["Base pay of $165,000 to $210,000 per year", { kind: "annual", low: 165000, high: 210000 }],
    ["$85 - $110/hr on a W2 contract", { kind: "hourly", low: 85, high: 110 }],
    ["Pays $120 per hour.", { kind: "hourly", low: 120, high: 120 }],
  ])("reads %s", (line, expected) => {
    expect(pay(line)).toMatchObject({ ...expected, evidence: line });
  });

  it.each([
    "£255,000 — £325,000 GBP",
    "CAD $140,000 - $170,000",
    "We raised $5 in seed funding from friends.",
    "No salary information here.",
  ])("ignores %s", (line) => {
    expect(pay(line)).toBeNull();
  });

  it("finds pay on a line that looks like a heading", () => {
    expect(parsePay(lines("Annual Salary:\n$320,000 — $320,000 USD"))).toMatchObject({ low: 320000, high: 320000 });
  });

  it("reads the USD range from the real fixture and ignores the GBP one", () => {
    expect(parsePay(lines(byId("5400153008").descriptionText))).toMatchObject({ low: 320000, high: 405000 });
    const london = postings().find((p) => p.location === "London, UK")!;
    expect(parsePay(lines(london.descriptionText))).toBeNull();
  });
});

describe("detectSeniority", () => {
  it.each([
    ["Senior Staff Software Engineer, API", "staff"],
    ["Senior Software Engineer, Full-stack", "senior"],
    ["Principal Engineer", "principal"],
    ["Engineering Manager, Platform", "manager"],
    ["Software Engineer Intern", "intern"],
    ["Junior Developer", "junior"],
  ])("reads %s from the title as %s", (title, level) => {
    expect(detectSeniority(title, [])).toMatchObject({ level, from: "title" });
  });

  it("falls back to years of experience", () => {
    const c = chunks("Requirements\n- Have 6+ years of experience building production software");
    expect(detectSeniority("Software Engineer", c)).toMatchObject({ level: "senior", from: "years" });
    expect(detectSeniority("Software Engineer", chunks("Requirements\n- 2-3 years with React"))).toMatchObject({ level: "mid" });
  });

  it("returns null with nothing to go on", () => {
    expect(detectSeniority("Software Engineer", chunks("About us\nWe make things."))).toBeNull();
  });
});

describe("location and employment", () => {
  it("matches a wanted city inside a multi-city location", () => {
    expect(matchLocation("New York City, NY | Austin, TX", ["Austin, TX"])).toBe("Austin, TX");
    expect(matchLocation("San Francisco, CA", ["Austin, TX"])).toBeNull();
  });

  it("matches whole words only, so an unquoted YAML list can't match by accident", () => {
    // `[New Orleans, LA]` in YAML is two items: "New Orleans" and "LA".
    expect(matchLocation("Dallas, TX", ["New Orleans", "LA"])).toBeNull();
    expect(matchLocation("Atlanta, GA", ["New Orleans", "LA"])).toBeNull();
    expect(matchLocation("New Orleans, LA (Hybrid)", ["New Orleans, LA"])).toBe("New Orleans, LA");
    expect(matchLocation("Remote; Kansas City, MO", ["Kansas City, KS"])).toBe("Kansas City, KS");
  });

  it("detects remote from the location or the text, but not 'not remote'", () => {
    expect(detectWorkplace("Remote - US", [])).toMatchObject({ remote: true });
    expect(detectWorkplace("Denver, CO", lines("Where\nThis role is remote within the US."))).toMatchObject({ remote: true });
    expect(detectWorkplace("Denver, CO", lines("Where\nThis role is not remote; hybrid 3 days a week."))).toMatchObject({
      remote: false,
      hybrid: true,
    });
  });

  it("detects employment type", () => {
    expect(detectEmploymentType("Contract React Developer", [], null)).toBe("contract");
    expect(detectEmploymentType("Engineer", lines("Terms\nThis is a 6-month contract-to-hire role."), null)).toBe("contract");
    expect(detectEmploymentType("Engineer", lines("Terms\nPart-time, 20 hours a week."), null)).toBe("part_time");
    expect(detectEmploymentType("Engineer", [], { kind: "annual", low: 1, high: 2, evidence: "" })).toBe("full_time");
    expect(detectEmploymentType("Engineer", [], null)).toBe("unknown");
  });
});

describe("BM25", () => {
  it("keeps tech tokens whole and drops stopwords", () => {
    expect(tokenize("Experience with Node.js, C++, C# and CI/CD for the team")).toEqual(["nodejs", "c++", "c#", "ci/cd"]);
  });

  it("weights rare terms above common ones", () => {
    const docs = [
      "typescript react postgres",
      "typescript react kubernetes",
      "typescript golang kubernetes",
      "typescript pgvector postgres",
    ].map(tokenize);
    const index = new Bm25Index(docs);
    expect(index.idf("pgvector")).toBeGreaterThan(index.idf("typescript"));
    const match = index.score(["pgvector", "typescript"], docs[3]!);
    expect(match.terms[0]!.term).toBe("pgvector");
    expect(index.score(["golang"], docs[0]!).score).toBe(0);
  });
});

describe("rankPosting", () => {
  const corpus = () => postings().map((p) => p.descriptionText);

  it("scores the five dimensions with quoted, checkable reasons", async () => {
    const ctx = await prepareRanker(fakeEmbedder(), exampleRankerProfile(), corpus());
    const fullStack = byId("5174743008");
    const r = await rankPosting(ctx, fullStack);

    expect(r.subScores).toMatchObject({ seniority: 100, location: 15, pay: 100 });
    expect(r.overall).toBeLessThanOrEqual(35); // on-site outside your locations caps the score
    expect(r.employmentType).toBe("full_time");
    expect(r.reasons.find((x) => x.dimension === "pay")).toMatchObject({ polarity: "strength", factKeys: ["preferences"] });
    expect(r.reasons.find((x) => x.dimension === "location")).toMatchObject({ polarity: "gap" });

    const text = normalizeForMatch([fullStack.title, fullStack.location, fullStack.descriptionText].join("\n"));
    for (const reason of r.reasons) expect(text).toContain(normalizeForMatch(reason.postingQuote));
    expect(r.summary).toMatch(/Ranked locally/);
  });

  it("ranks a matching remote posting above an on-site research role", async () => {
    const profile = exampleRankerProfile();
    const ctx = await prepareRanker(fakeEmbedder(), profile, corpus());
    const remoteFullStack = { ...byId("5174743008"), location: "Remote - US" };
    const economist = byId("5460515008");

    const good = await rankPosting(ctx, remoteFullStack);
    const bad = await rankPosting(ctx, economist);
    expect(good.subScores.location).toBe(95);
    expect(good.overall).toBeGreaterThan(bad.overall);
    expect(good.subScores.skills!).toBeGreaterThan(bad.subScores.skills!);
  });

  it("marks pay below your floor as a gap, and leaves pay null when none is listed", async () => {
    const ctx = await prepareRanker(fakeEmbedder(), exampleRankerProfile(), corpus());
    const base = { title: "Senior Software Engineer", company: "Acme", location: "Austin, TX" };
    const low = await rankPosting(ctx, { ...base, descriptionText: "Pay\n$120,000 - $140,000 a year" });
    expect(low.subScores.pay!).toBeLessThan(30);
    expect(low.reasons.find((x) => x.dimension === "pay")).toMatchObject({ polarity: "gap" });

    const none = await rankPosting(ctx, { ...base, descriptionText: "About\nWe build things in TypeScript." });
    expect(none.subScores.pay).toBeNull();
  });

  it("ranks preferred locations, then remote, then acceptable ones, then everywhere else", async () => {
    const base = exampleRankerProfile();
    const profile = {
      ...base,
      preferences: { ...base.preferences, locations: ["Austin, TX"], acceptable_locations: ["New Orleans, LA"], remote: true },
    };
    const ctx = await prepareRanker(fakeEmbedder(), profile, corpus());
    const at = async (location: string) =>
      (await rankPosting(ctx, { title: "Senior Software Engineer", company: "Acme", location, descriptionText: "About\nYou will build APIs in TypeScript." }))
        .subScores.location;

    expect(await at("Austin, TX")).toBe(100);
    expect(await at("Remote - US")).toBe(95);
    expect(await at("New Orleans, LA")).toBe(65);
    expect(await at("Chicago, IL")).toBe(15);
  });

  it.each([
    ["Remote | Europe", "Europe"],
    ["Remote | Ottawa, ON | Toronto, ON | Calgary, AB", "Ottawa"],
    ["Remote(Canada)", "Canada"],
    ["REMOTE (EU time zone)", "EU"],
  ])("treats %s as remote outside the US", async (location, region) => {
    const base = exampleRankerProfile();
    const ctx = await prepareRanker(fakeEmbedder(), { ...base, preferences: { ...base.preferences, prefer_remote: true } }, corpus());
    const r = await rankPosting(ctx, { title: "Senior Software Engineer", company: "Acme", location, descriptionText: "About\nYou will build APIs." });
    expect(r.subScores.location).toBe(15);
    expect(r.reasons).toContainEqual(expect.objectContaining({ dimension: "location", claim: `Remote, but only from ${region}.` }));
  });

  it.each([
    "Remote | North America",
    "Canada Remote | USA Remote",
    "REMOTE (US; East Coast time preferred)",
    "LATAM, Europe, USA, Canada, APAC",
    "London, UK; Remote-Friendly (Travel-Required) | San Francisco, CA | Seattle, WA",
    "REMOTE (worldwide)",
  ])("treats %s as remote you can take", (location) => {
    expect(remoteRegionLock([location])).toBeNull();
  });

  it("puts remote above preferred cities when remote is your first choice", async () => {
    const base = exampleRankerProfile();
    const profile = {
      ...base,
      preferences: { ...base.preferences, locations: ["Austin, TX"], acceptable_locations: ["New Orleans, LA"], prefer_remote: true },
    };
    const ctx = await prepareRanker(fakeEmbedder(), profile, corpus());
    const at = async (location: string) =>
      (await rankPosting(ctx, { title: "Senior Software Engineer", company: "Acme", location, descriptionText: "About\nYou will build APIs in TypeScript." }))
        .subScores.location;

    expect(await at("Remote - US")).toBe(100);
    expect(await at("Austin, TX | Remote")).toBe(100);
    expect(await at("Austin, TX")).toBe(90);
    expect(await at("New Orleans, LA")).toBe(65);
    expect(await at("Chicago, IL")).toBe(15);
  });

  it("scores non-engineering titles far lower when every target title is an engineering role", async () => {
    const base = exampleRankerProfile();
    const profile = { ...base, preferences: { ...base.preferences, titles: ["ai integration engineer"] } };
    const ctx = await prepareRanker(fakeEmbedder(), profile, corpus());
    const text = "About\nYou will work with customers deploying AI integrations in TypeScript.";
    const rank = (title: string) => rankPosting(ctx, { title, company: "Acme", location: "Austin, TX", descriptionText: text });

    const engineer = await rank("Applied AI Engineer");
    const recruiter = await rank("Recruiter, Applied AI");
    expect(recruiter.subScores.domain!).toBeLessThan(engineer.subScores.domain! * 0.5);
    expect(recruiter.reasons).toContainEqual(expect.objectContaining({ dimension: "domain", polarity: "gap", postingQuote: "Recruiter, Applied AI" }));

    // With a non-engineering target title in the list, the check stays off.
    const mixed = await prepareRanker(fakeEmbedder(), { ...base, preferences: { ...base.preferences, titles: ["ai integration engineer", "solutions consultant"] } }, corpus());
    const r = await rankPosting(mixed, { title: "Solutions Consultant", company: "Acme", location: "Austin, TX", descriptionText: text });
    expect(r.reasons.some((x) => x.claim.startsWith("Not an engineering role"))).toBe(false);
  });

  it("penalises phrases you said to avoid", async () => {
    const ctx = await prepareRanker(fakeEmbedder(), exampleRankerProfile(), corpus());
    const base = { title: "Senior Software Engineer", company: "Acme", location: "Austin, TX" };
    const clean = await rankPosting(ctx, { ...base, descriptionText: "About\nYou will build APIs in TypeScript." });
    const flagged = await rankPosting(ctx, {
      ...base,
      descriptionText: "About\nYou will build APIs in TypeScript.\nAn active security clearance is required.",
    });
    expect(flagged.overall).toBe(Math.max(0, clean.overall - 15));
    expect(flagged.reasons).toContainEqual(expect.objectContaining({ polarity: "gap", postingQuote: "An active security clearance is required." }));
  });

  it("works with an empty preferences section", async () => {
    const profile = { ...exampleRankerProfile(), preferences: PreferencesSchema.parse({}) };
    const ctx = await prepareRanker(fakeEmbedder(), profile, corpus());
    const r = await rankPosting(ctx, byId("5174743008"));
    expect(r.subScores).toMatchObject({ seniority: 60, location: 50, pay: null });
  });
});
