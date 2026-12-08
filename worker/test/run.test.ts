import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  ProfileFileSchema,
  SourcesFileSchema,
  listTodayPostings,
  parseYamlFile,
  postings,
  resumeVersions,
  runs,
  scores,
  seed,
  type Db,
} from "@outcome/db";
import { createTestDb } from "@outcome/db/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker, type WorkerOptions } from "../src/run";
import { DEFAULT_SCORING_CONFIG, type CreateMessage } from "../src/scoring/score";
import { fakeFetch, fixturePath, greenhouseFixture, readFixture } from "./helpers";

const recorded = () => readFixture<BetaMessage>("claude/fit-score-fullstack.json");

/**
 * Serves the recorded response for the Full-stack posting. Other postings get a minimal valid
 * score that quotes their own first line, so citation checks pass for every posting.
 */
function fakeClaude(): CreateMessage & { calls: number } {
  const state = { calls: 0 };
  const fn = async (params: MessageCreateParamsNonStreaming): Promise<BetaMessage> => {
    const calls = ++state.calls;
    const text = String(params.messages[0]!.content);
    if (text.includes("Title: Senior Software Engineer, Full-stack")) return recorded();
    const firstLine = text.split("\n")[5]!;
    const base = recorded();
    return {
      ...base,
      id: `msg_fake_${calls}`,
      content: [
        {
          type: "tool_use",
          id: `toolu_fake_${calls}`,
          name: "record_fit_score",
          caller: { type: "direct" },
          input: {
            overall: 30 + (calls % 5),
            sub_scores: { skills: 30, seniority: 40, domain: 30, location: 20, pay: null },
            reasons: [{ polarity: "gap", dimension: "skills", claim: "Different focus.", posting_quote: firstLine, fact_keys: [] }],
            employment_type: "full_time",
            recommended_resume_label: "not-a-real-resume",
            summary: "Weak fit.",
          },
        },
      ],
    } as BetaMessage;
  };
  return Object.defineProperty(fn, "calls", { get: () => state.calls }) as CreateMessage & { calls: number };
}

async function seedExample(db: Db) {
  const profilePath = fixturePath("../profile.example.yaml");
  const profile = parseYamlFile(profilePath, readFileSync(profilePath, "utf8"), ProfileFileSchema);
  const src = SourcesFileSchema.parse({ sources: [{ type: "greenhouse", name: "anthropic", board_token: "anthropic" }] });
  await seed(db, profile, src);
}

describe("runWorker", () => {
  let db: Db;
  let close: () => Promise<void>;
  let options: (overrides?: Partial<WorkerOptions>) => WorkerOptions;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    await seedExample(db);
    options = (overrides = {}) => ({
      db,
      fetchFn: fakeFetch(greenhouseFixture()),
      createMessage: fakeClaude(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 3,
      maxToScore: 25,
      ...overrides,
    });
  });
  afterEach(() => close());

  it("ingests, scores every new non-duplicate posting, and records usage and cost", async () => {
    const result = await runWorker(options());

    expect(result.status).toBe("succeeded");
    expect(result.stats.sources.anthropic).toMatchObject({ fetched: 7, new: 7, duplicates: 1, invalid: 0 });
    expect(result.stats.scoring).toMatchObject({ candidates: 6, attempted: 6, scored: 6, failed: [], remaining: 0 });

    const rows = await db.select().from(scores);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toMatchObject({ runId: result.runId, promptVersion: "fit-score.v1", model: "claude-opus-5-5" });
      expect(row.profileHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.inputTokens).toBeGreaterThan(0);
      expect(row.costUsd).toBeGreaterThan(0);
    }

    const [run] = await db.select().from(runs).where(eq(runs.id, result.runId));
    expect(run!.status).toBe("succeeded");
    expect(run!.finishedAt).toBeInstanceOf(Date);
    expect(run!.inputTokens).toBe(rows.reduce((n, r) => n + r.inputTokens, 0));
    expect(run!.costUsd).toBeCloseTo(rows.reduce((n, r) => n + r.costUsd!, 0), 6);
  });

  it("links the recommended resume by label and notes labels it doesn't know", async () => {
    const result = await runWorker(options());
    const [fullStack] = await db
      .select({ resumeId: scores.recommendedResumeVersionId, overall: scores.overall })
      .from(scores)
      .innerJoin(postings, eq(scores.postingId, postings.id))
      .where(eq(postings.externalId, "5174743008"));
    const [general] = await db.select().from(resumeVersions).where(eq(resumeVersions.label, "general-fullstack"));
    expect(fullStack!.resumeId).toBe(general!.id);
    expect(result.stats.scoring).toMatchObject({ unknownResumeLabels: ["not-a-real-resume"] });
  });

  it("does not rescore on the next run", async () => {
    await runWorker(options());
    const claude = fakeClaude();
    const second = await runWorker(options({ createMessage: claude }));

    expect(second.status).toBe("succeeded");
    expect(second.stats.scoring).toMatchObject({ candidates: 0, scored: 0 });
    expect(second.stats.sources.anthropic).toMatchObject({ new: 0, unchanged: 7 });
    expect(claude.calls).toBe(0);
    expect(await db.select().from(scores)).toHaveLength(6);
  });

  it("scores at most maxToScore postings and leaves the rest for later", async () => {
    const result = await runWorker(options({ maxToScore: 2 }));
    expect(result.stats.scoring).toMatchObject({ candidates: 6, scored: 2, remaining: 4 });
    const next = await runWorker(options({ maxToScore: 25 }));
    expect(next.stats.scoring).toMatchObject({ candidates: 4, scored: 4, remaining: 0 });
  });

  it("ingests only when scoring is off", async () => {
    const result = await runWorker(options({ createMessage: undefined }));
    expect(result.status).toBe("succeeded");
    expect(result.stats.scoring).toEqual({ skipped: "scoring disabled" });
    expect(await db.select().from(postings)).toHaveLength(7);
    expect(await db.select().from(scores)).toHaveLength(0);
  });

  it("marks the run failed when the only source fails, and keeps going without crashing", async () => {
    const result = await runWorker(options({ fetchFn: fakeFetch({}, 503) }));
    expect(result.status).toBe("failed");
    expect(result.stats.sourceErrors).toEqual([
      { source: "anthropic", error: 'Greenhouse board "anthropic" returned HTTP 503' },
    ]);
  });

  it("stops scoring and fails the run on bad credentials", async () => {
    let calls = 0;
    const createMessage: CreateMessage = async () => {
      calls++;
      throw new Anthropic.AuthenticationError(401, { message: "invalid x-api-key" }, "invalid x-api-key", new Headers());
    };
    const result = await runWorker(options({ createMessage, concurrency: 1 }));
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/rejected the credentials/);
    expect(calls).toBe(1);
    const [run] = await db.select().from(runs).where(eq(runs.id, result.runId));
    expect(run).toMatchObject({ status: "failed", error: expect.stringMatching(/credentials/) });
  });

  it("records failed scores and marks the run partial", async () => {
    const good = fakeClaude();
    let n = 0;
    const createMessage: CreateMessage = async (params) => {
      if (n++ === 0) throw new Anthropic.InternalServerError(500, { message: "overloaded" }, "overloaded", new Headers());
      return good(params);
    };
    const result = await runWorker(options({ createMessage, concurrency: 1 }));
    expect(result.status).toBe("partial");
    expect(result.stats.scoring).toMatchObject({ scored: 5, remaining: 1 });
    expect((result.stats.scoring as { failed: unknown[] }).failed).toHaveLength(1);
  });
});

describe("listTodayPostings", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    await seedExample(db);
    await runWorker({
      db,
      fetchFn: fakeFetch(greenhouseFixture()),
      createMessage: fakeClaude(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 2,
      maxToScore: 25,
    });
  });
  afterEach(() => close());

  it("lists scored postings best first, with the locations of their duplicates", async () => {
    const items = await listTodayPostings(db);
    expect(items).toHaveLength(6);
    const overall = items.map((i) => i.score.overall);
    expect(overall).toEqual([...overall].sort((a, b) => b - a));

    const fullStack = items.find((i) => i.title === "Senior Software Engineer, Full-stack")!;
    expect(fullStack.recommendedResume).toBe("general-fullstack");
    expect(fullStack.score.reasons.length).toBeGreaterThan(0);

    const economist = items.find((i) => i.title.startsWith("Regional Research Economist"))!;
    expect(economist.location).toBe("Sydney, Australia");
    expect(economist.alsoPostedIn).toEqual(["Bangalore, India"]);
  });

  it("shows only postings first seen in the last 24 hours unless asked for all", async () => {
    const tomorrow = new Date(Date.now() + 25 * 60 * 60 * 1000);
    expect(await listTodayPostings(db, { now: tomorrow })).toHaveLength(0);
    expect(await listTodayPostings(db, { now: tomorrow, all: true })).toHaveLength(6);
  });
});
