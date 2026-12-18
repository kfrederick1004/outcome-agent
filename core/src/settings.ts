import { z } from "zod";

/**
 * Non-secret settings, kept in `outcome.settings.json` at the repo root and committed.
 * Secrets (API keys, OAuth tokens) live only in `.env`. Environment variables override:
 * MATCH_MODEL, DRAFT_MODEL, RESUME_MODEL, DEMO_LIVE_PER_HOUR, DEMO_REQUESTS_PER_HOUR.
 */
export const SettingsSchema = z.strictObject({
  $schema: z.string().optional(),
  models: z
    .strictObject({
      /** Cheaper model: one call per posting. */
      matching: z.string().min(1).default("claude-haiku-5-5"),
      /** Stronger model: one call per draft a person asks for. */
      drafting: z.string().min(1).default("claude-opus-5-5"),
      /** Turns a pasted resume into a profile. */
      resume: z.string().min(1).default("claude-haiku-5-5"),
    })
    .default({ matching: "claude-haiku-5-5", drafting: "claude-opus-5-5", resume: "claude-haiku-5-5" }),
  demo: z
    .strictObject({
      /** Live Claude requests (a batch of matches, one draft or one resume) per visitor per hour. */
      liveRequestsPerHour: z.number().int().min(0).default(10),
      /** Any uncached request, Claude or not, per visitor per hour. */
      requestsPerHour: z.number().int().min(1).default(60),
      /** Longest resume or posting accepted, in characters. */
      maxInputChars: z.number().int().min(1000).default(12000),
      /** Most postings matched live in one request. */
      maxJobsPerRequest: z.number().int().min(1).default(15),
      maxOutputTokens: z
        .strictObject({
          match: z.number().int().min(256).default(2000),
          draft: z.number().int().min(256).default(3000),
          resume: z.number().int().min(256).default(4000),
        })
        .default({ match: 2000, draft: 3000, resume: 4000 }),
    })
    .default({ liveRequestsPerHour: 10, requestsPerHour: 60, maxInputChars: 12000, maxJobsPerRequest: 15, maxOutputTokens: { match: 2000, draft: 3000, resume: 4000 } }),
  schedule: z
    .strictObject({
      /** Local time the daily worker run starts (self-hosted, macOS launchd). */
      hour: z.number().int().min(0).max(23).default(6),
      minute: z.number().int().min(0).max(59).default(0),
    })
    .default({ hour: 6, minute: 0 }),
  sources: z
    .strictObject({
      /** Source types the worker fetches; others in sources.yaml are skipped. */
      enabled: z
        .array(z.enum(["greenhouse", "ashby", "lever", "hn_whos_hiring", "remotive", "remoteok", "jobicy", "himalayas"]))
        .default(["greenhouse", "ashby", "lever", "hn_whos_hiring", "remotive", "remoteok", "jobicy", "himalayas"]),
    })
    .default({ enabled: ["greenhouse", "ashby", "lever", "hn_whos_hiring", "remotive", "remoteok", "jobicy", "himalayas"] }),
});
export type Settings = z.infer<typeof SettingsSchema>;

const int = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

/** Validates the settings file's contents and applies environment overrides. */
export function resolveSettings(raw: unknown = {}, env: Record<string, string | undefined> = {}): Settings {
  const s = SettingsSchema.parse(raw ?? {});
  return {
    ...s,
    models: {
      matching: env.MATCH_MODEL || s.models.matching,
      drafting: env.DRAFT_MODEL || s.models.drafting,
      resume: env.RESUME_MODEL || s.models.resume,
    },
    demo: {
      ...s.demo,
      liveRequestsPerHour: int(env.DEMO_LIVE_PER_HOUR) ?? s.demo.liveRequestsPerHour,
      requestsPerHour: int(env.DEMO_REQUESTS_PER_HOUR) ?? s.demo.requestsPerHour,
    },
  };
}
