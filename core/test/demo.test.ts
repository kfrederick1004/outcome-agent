import { describe, expect, it } from "vitest";
import cacheJson from "../src/demo/cache.json" with { type: "json" };
import {
  cacheKey,
  ClaudeCallError,
  DemoCacheSchema,
  demoDigest,
  DemoLimitError,
  DemoService,
  DigestPreview,
  KeywordMatcher,
  resolveSettings,
  SAMPLE_JOBS,
  SAMPLE_PROFILES,
  TemplateDrafter,
  type StructuredCaller,
} from "../src/index";
import { fixtureCaller } from "../evals/fixture-caller";

const cache = DemoCacheSchema.parse(cacheJson);
const maya = SAMPLE_PROFILES["fullstack-engineer"];
const custom = { ...maya, name: "Custom Person" };
const settings = resolveSettings({ demo: { liveRequestsPerHour: 2, requestsPerHour: 5 } });
const pasted = { ...SAMPLE_JOBS[0]!, id: "pasted-abc", source: "Pasted" };

function failing(kind: ClaudeCallError["kind"]) {
  const fn = Object.assign(
    async (): Promise<never> => {
      fn.calls++;
      throw new ClaudeCallError("nope", kind);
    },
    { calls: 0 },
  ) satisfies StructuredCaller;
  return fn;
}

describe("demo cache", () => {
  it("covers every sample profile × sample job, matching what the engines produce today", () => {
    expect(Object.keys(cache.entries)).toHaveLength(45);
    if (cache.engines.match !== "keyword") return; // a Claude-built cache can't be recomputed for free
    const keyword = new KeywordMatcher(() => new Date(cache.builtAt));
    const template = new TemplateDrafter();
    for (const [id, profile] of Object.entries(SAMPLE_PROFILES)) {
      for (const job of SAMPLE_JOBS) {
        const entry = cache.entries[cacheKey(id, job.id)]!;
        const match = keyword.matchSync(profile, job);
        expect(entry.match, `${id}/${job.id} is stale: run pnpm demo:cache`).toEqual(match);
        expect(entry.draft).toEqual(template.draftSync(profile, job, match));
      }
    }
  });
});

describe("DemoService", () => {
  it("serves sample profiles from the cache with no API calls and no rate limit", async () => {
    const caller = fixtureCaller();
    const demo = new DemoService({ settings, cache, caller });
    for (let i = 0; i < 20; i++) {
      const r = await demo.matchJobs({ client: "ip", profileId: "fullstack-engineer", profile: maya, jobs: SAMPLE_JOBS });
      expect(r.results.every((x) => x.origin === "cache")).toBe(true);
    }
    const d = await demo.draft({ client: "ip", profileId: "fullstack-engineer", profile: maya, job: SAMPLE_JOBS[0]!, match: cache.entries["fullstack-engineer/j01"]!.match });
    expect(d.origin).toBe("cache");
    expect(caller.calls).toBe(0);
  });

  it("uses the profile on file for a sample id, not whatever the client sent", async () => {
    const demo = new DemoService({ settings, cache, caller: null });
    const r = await demo.matchJobs({ client: "ip", profileId: "fullstack-engineer", profile: custom, jobs: [pasted] });
    expect(r.results[0]!.match).toEqual(new KeywordMatcher().matchSync(maya, pasted));
  });

  it("falls back to the free engines, with a notice, when Claude isn't configured", async () => {
    const demo = new DemoService({ settings, cache, caller: null });
    const r = await demo.matchJobs({ client: "ip", profile: custom, jobs: SAMPLE_JOBS.slice(0, 3) });
    expect(r.results.map((x) => x.origin)).toEqual(["keyword", "keyword", "keyword"]);
    expect(r.notice).toMatch(/free keyword engine/);
    const d = await demo.draft({ client: "ip", profile: custom, job: pasted, match: r.results[0]!.match });
    expect(d.origin).toBe("template");
  });

  it("uses Claude for live requests, then the free engines once the visitor hits the hourly limit", async () => {
    const caller = fixtureCaller();
    const demo = new DemoService({ settings, cache, caller });
    const jobs = [SAMPLE_JOBS[0]!];
    const first = await demo.matchJobs({ client: "a", profile: { ...maya, name: "Live" }, jobs });
    expect(first.results[0]!.origin).toBe("claude");
    await demo.matchJobs({ client: "a", profile: { ...maya, name: "Live 2" }, jobs });
    const third = await demo.matchJobs({ client: "a", profile: { ...maya, name: "Live 3" }, jobs });
    expect(third.results[0]!.origin).toBe("keyword");
    expect(third.notice).toMatch(/for the hour/);
    // Another visitor still gets Claude.
    expect((await demo.matchJobs({ client: "b", profile: { ...maya, name: "Live 4" }, jobs })).results[0]!.origin).toBe("claude");
    // A repeat of an earlier request comes from the result cache, free.
    const before = caller.calls;
    await demo.matchJobs({ client: "c", profile: { ...maya, name: "Live" }, jobs });
    expect(caller.calls).toBe(before);
  });

  it("never shows an error page when Claude fails: it falls back per posting", async () => {
    const demo = new DemoService({ settings, cache, caller: failing("unavailable") });
    const r = await demo.matchJobs({ client: "ip", profile: custom, jobs: SAMPLE_JOBS.slice(0, 2) });
    expect(r.results.map((x) => x.origin)).toEqual(["keyword", "keyword"]);
    expect(r.notice).toMatch(/couldn't be reached/);
    const d = await demo.draft({ client: "ip2", profile: custom, job: pasted, match: r.results[0]!.match });
    expect(d).toMatchObject({ origin: "template" });
    const p = await demo.resumeToProfile({ client: "ip3", text: `Taylor Brooks\n\nEngineer at Acme, Jan 2020 – Present\n- Built React apps used by thousands of customers every day\n- Ran Postgres migrations on a large production database without downtime\n- Set up CI/CD with automated testing for every pull request across the team` });
    expect(p.origin).toBe("keyword");
  });

  it("refuses a visitor far over the request limit, and oversized resumes", async () => {
    const demo = new DemoService({ settings, cache, caller: null });
    for (let i = 0; i < 5; i++) await demo.matchJobs({ client: "x", profile: { ...custom, name: `P${i}` }, jobs: [pasted] });
    await expect(demo.matchJobs({ client: "x", profile: { ...custom, name: "P9" }, jobs: [pasted] })).rejects.toThrow(DemoLimitError);
    await expect(demo.resumeToProfile({ client: "y", text: "x".repeat(20_000) })).rejects.toThrow(DemoLimitError);
  });
});

describe("digest preview", () => {
  it("renders approved jobs with the same renderer as the email, and sends nothing", async () => {
    const items = ["j04", "j01"].map((id) => ({ job: SAMPLE_JOBS.find((j) => j.id === id)!, match: cache.entries[`fullstack-engineer/${id}`]!.match }));
    const email = demoDigest(items, "https://outcomeagent.app");
    expect(email.subject).toMatch(/^Outcome Agent: 2 new matches · top 100: Senior Full-Stack Engineer at Harborview Software$/);
    expect(email.text.indexOf("Senior Full-Stack Engineer")).toBeLessThan(email.text.indexOf("Product Engineer"));
    expect(email.html).toContain("via Sample jobs");
    expect(email.text).toContain("Nothing has been sent or applied for.");
    const preview = new DigestPreview();
    expect(await preview.deliver(email)).toEqual({ delivered: false, preview: email });
  });
});
