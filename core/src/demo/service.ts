import { z } from "zod";
import { ClaudeCallError, type StructuredCaller } from "../claude";
import { ClaudeDrafter, DraftSchema, TemplateDrafter, type Draft } from "../draft";
import { JobPostingSchema, type JobPosting } from "../jobs/types";
import { ClaudeMatcher } from "../match/claude";
import { KeywordMatcher } from "../match/keyword";
import { MatchResultSchema, type MatchResult } from "../match/types";
import type { Profile } from "../profile";
import { profileFromResume, profileFromResumeText } from "../resume";
import { isSampleProfileId, SAMPLE_PROFILES } from "../samples/profiles";
import { sampleJob } from "../samples/jobs";
import type { Settings } from "../settings";
import { hashKey, LruCache, RateLimiter } from "./limits";

export const DemoCacheSchema = z.strictObject({
  builtAt: z.string(),
  engines: z.strictObject({ match: z.string(), draft: z.string() }),
  entries: z.record(z.string(), z.strictObject({ match: MatchResultSchema, draft: DraftSchema })),
});
export type DemoCache = z.infer<typeof DemoCacheSchema>;
export const cacheKey = (profileId: string, jobId: string) => `${profileId}/${jobId}`;

/** Where a result came from, shown in the UI so a visitor knows what ran. */
export type Origin = "cache" | "claude" | "keyword" | "template";

export class DemoLimitError extends Error {
  override name = "DemoLimitError";
}

export type DemoDeps = {
  settings: Settings;
  cache: DemoCache;
  /** Null when no Anthropic credentials are configured: everything live then uses the free engines. */
  caller: StructuredCaller | null;
  now?: () => number;
};

const FREE_NOTICE = "Live Claude analysis is off for this demo right now, so this uses the free keyword engine.";
const LIMIT_NOTICE = "You've used this demo's live Claude requests for the hour, so this uses the free keyword engine.";
const FAILED_NOTICE = "Claude couldn't be reached just now, so this uses the free keyword engine.";

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/**
 * The public demo's server side. Sample profiles against sample jobs come from the committed
 * cache (no API calls). Anything else is live: Claude when credentials exist and the visitor
 * is under the hourly limit, the free engines otherwise. It never sends email and holds no
 * visitor data beyond an in-memory result cache.
 */
export class DemoService {
  private readonly keyword: KeywordMatcher;
  private readonly template = new TemplateDrafter();
  private readonly live: RateLimiter;
  private readonly any: RateLimiter;
  private readonly results = new LruCache<{ match: MatchResult }>(1000);
  private readonly drafts = new LruCache<Draft>(300);

  constructor(private readonly deps: DemoDeps) {
    const now = deps.now ?? Date.now;
    this.keyword = new KeywordMatcher(() => new Date(now()));
    this.live = new RateLimiter(deps.settings.demo.liveRequestsPerHour, 3_600_000, now);
    this.any = new RateLimiter(deps.settings.demo.requestsPerHour, 3_600_000, now);
  }

  get claudeEnabled(): boolean {
    return this.deps.caller !== null;
  }

  /** Counts an uncached request; throws when the visitor is far over the limit. */
  private admit(client: string) {
    if (!this.any.take(client)) {
      throw new DemoLimitError("That's a lot of requests in an hour. Try again later, or keep exploring with a sample profile.");
    }
  }

  /** Decides whether this request may call Claude, and why not if it can't. */
  private claudeFor(client: string): { caller: StructuredCaller } | { notice: string } {
    if (!this.deps.caller) return { notice: FREE_NOTICE };
    if (!this.live.take(client)) return { notice: LIMIT_NOTICE };
    return { caller: this.deps.caller };
  }

  cached(profileId: string | undefined, jobId: string) {
    if (!profileId || !isSampleProfileId(profileId) || !sampleJob(jobId)) return undefined;
    return this.deps.cache.entries[cacheKey(profileId, jobId)];
  }

  async matchJobs(args: { client: string; profileId?: string; profile: Profile; jobs: JobPosting[] }): Promise<{
    results: { job: JobPosting; match: MatchResult; origin: Origin }[];
    notice?: string;
  }> {
    const { settings } = this.deps;
    const profile = args.profileId && isSampleProfileId(args.profileId) ? SAMPLE_PROFILES[args.profileId] : args.profile;
    const jobs = args.jobs.slice(0, settings.demo.maxJobsPerRequest).map((j) => JobPostingSchema.parse(j));
    const cachedAll = jobs.map((j) => this.cached(args.profileId, j.id));
    if (cachedAll.every(Boolean)) {
      return { results: jobs.map((job, i) => ({ job, match: cachedAll[i]!.match, origin: "cache" as const })) };
    }

    this.admit(args.client);
    for (const j of jobs) {
      if (j.description.length > settings.demo.maxInputChars) j.description = j.description.slice(0, settings.demo.maxInputChars);
    }
    const profileKey = JSON.stringify(profile);
    const key = (j: JobPosting) => hashKey(profileKey, j.id, j.description);
    const todo = jobs.filter((j, i) => !cachedAll[i] && !this.results.get(key(j)));
    const claude = todo.length ? this.claudeFor(args.client) : null;
    let notice = claude && "notice" in claude ? claude.notice : undefined;
    const fresh = new Map<string, { match: MatchResult; origin: Origin }>();

    await mapLimit(todo, 5, async (job) => {
      if (claude && "caller" in claude) {
        try {
          const matcher = new ClaudeMatcher(claude.caller, {
            model: settings.models.matching,
            maxTokens: settings.demo.maxOutputTokens.match,
            maxInputChars: settings.demo.maxInputChars,
          });
          const match = await matcher.match(profile, job);
          this.results.set(key(job), { match });
          fresh.set(job.id, { match, origin: "claude" });
          return;
        } catch (err) {
          notice = err instanceof ClaudeCallError && err.kind === "rate_limited" ? LIMIT_NOTICE : FAILED_NOTICE;
        }
      }
      const match = this.keyword.matchSync(profile, job);
      fresh.set(job.id, { match, origin: "keyword" });
    });

    const results = jobs.map((job, i) => {
      const c = cachedAll[i];
      if (c) return { job, match: c.match, origin: "cache" as const };
      const f = fresh.get(job.id);
      if (f) return { job, ...f };
      const hit = this.results.get(key(job))!;
      return { job, match: hit.match, origin: hit.match.engine.startsWith("claude") ? ("claude" as const) : ("keyword" as const) };
    });
    return { results, ...(notice ? { notice } : {}) };
  }

  async draft(args: { client: string; profileId?: string; profile: Profile; job: JobPosting; match: MatchResult }): Promise<{
    draft: Draft;
    origin: Origin;
    notice?: string;
  }> {
    const hit = this.cached(args.profileId, args.job.id);
    if (hit) return { draft: hit.draft, origin: "cache" };
    const profile = args.profileId && isSampleProfileId(args.profileId) ? SAMPLE_PROFILES[args.profileId] : args.profile;
    const job = JobPostingSchema.parse(args.job);
    const match = MatchResultSchema.parse(args.match);
    const key = hashKey(JSON.stringify(profile), job.id, job.description, String(match.score));
    const seen = this.drafts.get(key);
    if (seen) return { draft: seen, origin: seen.engine.startsWith("claude") ? "claude" : "template" };

    this.admit(args.client);
    const claude = this.claudeFor(args.client);
    if ("caller" in claude) {
      try {
        const { settings } = this.deps;
        const draft = await new ClaudeDrafter(claude.caller, {
          model: settings.models.drafting,
          maxTokens: settings.demo.maxOutputTokens.draft,
          maxInputChars: settings.demo.maxInputChars,
        }).draft(profile, job, match);
        this.drafts.set(key, draft);
        return { draft, origin: "claude" };
      } catch (err) {
        const notice = err instanceof ClaudeCallError && err.kind === "rate_limited" ? LIMIT_NOTICE : FAILED_NOTICE;
        return { draft: this.template.draftSync(profile, job, match), origin: "template", notice: notice.replace("keyword engine", "template drafter") };
      }
    }
    return { draft: this.template.draftSync(profile, job, match), origin: "template", notice: claude.notice.replace("keyword engine", "template drafter") };
  }

  async resumeToProfile(args: { client: string; text: string }): Promise<{ profile: Profile; origin: "claude" | "keyword"; notice?: string }> {
    const { settings } = this.deps;
    if (args.text.length > settings.demo.maxInputChars) {
      throw new DemoLimitError(`That resume is over ${settings.demo.maxInputChars.toLocaleString("en-US")} characters. Paste a shorter version.`);
    }
    this.admit(args.client);
    const claude = this.claudeFor(args.client);
    if ("caller" in claude) {
      try {
        const profile = await profileFromResume(args.text, claude.caller, {
          model: settings.models.resume,
          maxTokens: settings.demo.maxOutputTokens.resume,
        });
        return { profile, origin: "claude" };
      } catch (err) {
        if (!(err instanceof ClaudeCallError)) throw err;
        return { profile: profileFromResumeText(args.text), origin: "keyword", notice: FAILED_NOTICE.replace("keyword engine", "basic resume reader") };
      }
    }
    return { profile: profileFromResumeText(args.text), origin: "keyword", notice: claude.notice.replace("keyword engine", "basic resume reader") };
  }
}
