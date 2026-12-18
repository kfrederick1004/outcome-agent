import { describe, expect, it } from "vitest";
import {
  ClaudeCallError,
  ClaudeMatcher,
  extractRequirements,
  KeywordMatcher,
  SAMPLE_JOBS,
  SAMPLE_PROFILES,
  tokens,
  verdictFor,
  type JobPosting,
  type StructuredCaller,
} from "../src/index";
import { fixtureCaller } from "../evals/fixture-caller";

const NOW = () => new Date("2026-12-18T12:00:00Z");
const keyword = new KeywordMatcher(NOW);
const job = (id: string) => SAMPLE_JOBS.find((j) => j.id === id)!;
const maya = SAMPLE_PROFILES["fullstack-engineer"];
const alex = SAMPLE_PROFILES["freelance-contractor"];

describe("extractRequirements", () => {
  it("splits required and nice-to-have lines by heading", () => {
    const r = extractRequirements(job("j01").description);
    expect(r.required).toHaveLength(5);
    expect(r.required[0]).toBe("5+ years of professional software engineering experience");
    expect(r.nice).toEqual(["Experience mentoring other engineers", "Background in healthcare or billing products"]);
  });

  it("falls back to requirement-like bullets, then sentences, when there are no headings", () => {
    expect(extractRequirements("- 3 years of Python\n- Free lunch").required).toEqual(["3 years of Python"]);
    expect(extractRequirements("We need someone with experience in Kubernetes. Lunch is free.").required).toEqual([
      "We need someone with experience in Kubernetes.",
    ]);
  });
});

describe("tokens", () => {
  it("maps synonyms to one term", () => {
    expect(tokens("PostgreSQL and Node.js on Amazon Web Services")).toEqual(["postgres", "node", "aws"]);
    expect(tokens("WCAG AA accessible components")).toContain("accessibility");
  });
});

describe("KeywordMatcher", () => {
  it("cites the experience behind each requirement it marks as met", async () => {
    const r = await keyword.match(maya, job("j01"));
    expect(r.verdict).toBe("strong");
    const pg = r.met.find((m) => m.requirement.startsWith("Solid PostgreSQL"));
    expect(pg).toMatchObject({ experience: "Senior Software Engineer at Ledgerline" });
    expect(pg!.evidence).toContain("PostgreSQL schema");
    expect(r.engine).toBe("keyword");
  });

  it("lists what's missing, including a years gap", async () => {
    const r = await keyword.match(maya, job("j03"));
    expect(r.verdict).toBe("none");
    expect(r.missing.map((m) => m.requirement)).toContain("Deep Kubernetes experience operating large multi-tenant clusters");
    expect(r.notes.some((n) => !n.ok && n.text.includes("San Francisco"))).toBe(true);
  });

  it("rules out on-site jobs for a remote-only profile even when the skills fit", async () => {
    const r = await keyword.match(alex, job("j13"));
    expect(r.met.length).toBeGreaterThan(0);
    expect(r.score).toBeLessThanOrEqual(40);
    expect(r.notes).toContainEqual({ ok: false, text: "Not remote (Chicago, IL (on-site)); you want remote work only." });
  });

  it("flags pay below the floor and the wrong job type", async () => {
    const r = await keyword.match(alex, job("j14"));
    expect(r.verdict).toBe("partial");
    expect(r.notes.filter((n) => !n.ok).map((n) => n.text)).toEqual([
      "Pays $120k–$140k, below your $187k floor.",
      "Full-time role; you're looking for contract work.",
    ]);
  });

  it("lowers the score for phrases the profile avoids", async () => {
    const posting: JobPosting = { ...job("j01"), id: "x", description: `${job("j01").description}\nRequires an active security clearance.` };
    const plain = await keyword.match(maya, job("j01"));
    const avoided = await keyword.match(maya, posting);
    expect(avoided.score).toBe(plain.score - 20);
  });

  it("uses the shared verdict bands", () => {
    expect([verdictFor(70), verdictFor(69), verdictFor(45), verdictFor(44)]).toEqual(["strong", "partial", "partial", "none"]);
  });
});

describe("ClaudeMatcher", () => {
  it("sends the profile without contact details and maps the score to a verdict", async () => {
    const call = fixtureCaller();
    const seen: string[] = [];
    const spy: StructuredCaller = (req) => {
      seen.push(req.user);
      expect(req).toMatchObject({ model: "claude-haiku-5-5", effort: "low", fallbacks: false, maxTokens: 2000 });
      return call(req);
    };
    const r = await new ClaudeMatcher(spy, { model: "claude-haiku-5-5", maxTokens: 2000 }).match(maya, job("j01"));
    expect(r).toMatchObject({ score: 91, verdict: "strong", engine: "claude:claude-haiku-5-5" });
    expect(seen[0]).not.toContain("maya.chen@example.com");
    expect(seen[0]).toContain("Title: Senior Full-Stack Engineer");
  });

  it("rejects output that doesn't match the schema", async () => {
    const bad: StructuredCaller = async () => ({ output: { score: 300, summary: "", met: [], missing: [], notes: [] }, model: "m", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } });
    await expect(new ClaudeMatcher(bad, { model: "m", maxTokens: 100 }).match(maya, job("j01"))).rejects.toThrow(ClaudeCallError);
  });
});
