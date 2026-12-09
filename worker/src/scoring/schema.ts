import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { SUB_SCORE_KEYS } from "@outcome/db";
import { z } from "zod";

export const TOOL_NAME = "record_fit_score";
export const EMPLOYMENT_TYPES = ["full_time", "contract", "part_time", "internship", "unknown"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

const score = z.number().int().min(0).max(100);

/** Zod is the source of truth for validation; strict tool schemas can't express numeric bounds. */
export const FitScoreInputSchema = z.strictObject({
  overall: score,
  sub_scores: z.strictObject({
    skills: score,
    seniority: score,
    domain: score,
    location: score,
    pay: score.nullable(),
  }),
  reasons: z
    .array(
      z.strictObject({
        polarity: z.enum(["strength", "gap"]),
        dimension: z.enum(SUB_SCORE_KEYS),
        claim: z.string().trim().min(1),
        posting_quote: z.string().trim().min(1),
        fact_keys: z.array(z.string().min(1)),
      }),
    )
    .min(1)
    .max(12),
  employment_type: z.enum(EMPLOYMENT_TYPES),
  recommended_resume_label: z.string().min(1).nullable(),
  summary: z.string().trim().min(1),
});
export type FitScoreInput = z.infer<typeof FitScoreInputSchema>;

const intScore = { type: "integer", description: "0 to 100" } as const;

export const fitScoreTool: BetaTool = {
  name: TOOL_NAME,
  description:
    "Record the fit score for this posting. Call exactly once. Every reason quotes one line of the posting verbatim and lists the profile fact keys it relies on.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["overall", "sub_scores", "reasons", "employment_type", "recommended_resume_label", "summary"],
    properties: {
      overall: intScore,
      sub_scores: {
        type: "object",
        additionalProperties: false,
        required: [...SUB_SCORE_KEYS],
        properties: {
          skills: intScore,
          seniority: intScore,
          domain: intScore,
          location: intScore,
          pay: { type: ["integer", "null"], description: "0 to 100, or null when the posting lists no pay" },
        },
      },
      reasons: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["polarity", "dimension", "claim", "posting_quote", "fact_keys"],
          properties: {
            polarity: { type: "string", enum: ["strength", "gap"] },
            dimension: { type: "string", enum: [...SUB_SCORE_KEYS] },
            claim: { type: "string" },
            posting_quote: { type: "string", description: "Copied exactly from one line of the posting" },
            fact_keys: { type: "array", items: { type: "string" } },
          },
        },
      },
      employment_type: { type: "string", enum: [...EMPLOYMENT_TYPES] },
      recommended_resume_label: { type: ["string", "null"] },
      summary: { type: "string" },
    },
  },
};
