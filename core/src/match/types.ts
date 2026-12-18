import { z } from "zod";
import type { JobPosting } from "../jobs/types";
import type { Profile } from "../profile";

export const VERDICTS = ["strong", "partial", "none"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Score bands shared by every matcher, so "strong" means the same thing whichever engine ran. */
export const VERDICT_BANDS = { strong: 70, partial: 45 } as const;

export function verdictFor(score: number): Verdict {
  if (score >= VERDICT_BANDS.strong) return "strong";
  if (score >= VERDICT_BANDS.partial) return "partial";
  return "none";
}

export const MatchResultSchema = z.strictObject({
  score: z.number().int().min(0).max(100),
  verdict: z.enum(VERDICTS),
  summary: z.string().min(1),
  /** Requirements you meet, each with the experience that shows it. */
  met: z.array(
    z.strictObject({
      requirement: z.string().min(1),
      evidence: z.string().min(1),
      /** "Senior Software Engineer at Ledgerline", or null for a skill or overall fact. */
      experience: z.string().nullable(),
    }),
  ),
  /** Requirements with no evidence in the profile. */
  missing: z.array(z.strictObject({ requirement: z.string().min(1), note: z.string().nullable() })),
  /** Location, pay and job-type observations: "Remote, as you prefer", "Pays below your floor". */
  notes: z.array(z.strictObject({ ok: z.boolean(), text: z.string().min(1) })),
  /** Which engine produced this: "keyword" or "claude:<model>". */
  engine: z.string().min(1),
});
export type MatchResult = z.infer<typeof MatchResultSchema>;

export interface Matcher {
  readonly engine: string;
  match(profile: Profile, job: JobPosting): Promise<MatchResult>;
}
