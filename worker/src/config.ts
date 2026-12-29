import { z } from "zod";
import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from "./scoring/score";

const EnvSchema = z.object({
  SCORING_MODEL: z.string().min(1).default(DEFAULT_SCORING_CONFIG.model),
  SCORING_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default(DEFAULT_SCORING_CONFIG.effort),
  SCORING_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
  // 0 = Claude off: postings are only ranked locally, for free.
  SCORING_MAX_PER_RUN: z.coerce.number().int().min(0).default(0),
});

export type WorkerConfig = { scoring: ScoringConfig; concurrency: number; maxToScore: number };

export function readWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  // Treat empty strings in .env as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  const e = EnvSchema.parse(cleaned);
  return {
    scoring: { ...DEFAULT_SCORING_CONFIG, model: e.SCORING_MODEL, effort: e.SCORING_EFFORT },
    concurrency: e.SCORING_CONCURRENCY,
    maxToScore: e.SCORING_MAX_PER_RUN,
  };
}
