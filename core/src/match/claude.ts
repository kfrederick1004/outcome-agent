import { z } from "zod";
import { validateOutput, type Effort, type StructuredCaller } from "../claude";
import type { JobPosting } from "../jobs/types";
import type { Profile } from "../profile";
import { MATCH_PROMPT } from "../prompts";
import { verdictFor, type Matcher, type MatchResult } from "./types";

/** What Claude is asked to return. Loose on purpose: structured outputs can't express bounds. */
export const ClaudeMatchOutput = z.object({
  score: z.number(),
  summary: z.string(),
  met: z.array(z.object({ requirement: z.string(), evidence: z.string(), experience: z.string().nullable() })),
  missing: z.array(z.object({ requirement: z.string(), note: z.string().nullable() })),
  notes: z.array(z.object({ ok: z.boolean(), text: z.string() })),
});

const Strict = z.strictObject({
  score: z.number().min(0).max(100),
  summary: z.string().trim().min(1),
  met: z.array(z.strictObject({ requirement: z.string().trim().min(1), evidence: z.string().trim().min(1), experience: z.string().trim().min(1).nullable() })).max(20),
  missing: z.array(z.strictObject({ requirement: z.string().trim().min(1), note: z.string().nullable() })).max(20),
  notes: z.array(z.strictObject({ ok: z.boolean(), text: z.string().trim().min(1) })).max(10),
});

/** The profile as Claude sees it: no contact details, which never leave for an API. */
export function profileForPrompt(p: Profile): string {
  const { contact: _contact, ...rest } = p;
  return JSON.stringify(rest, null, 1);
}

export function postingForPrompt(j: JobPosting): string {
  const salary = j.salary ? `$${j.salary.min.toLocaleString("en-US")}–$${j.salary.max.toLocaleString("en-US")} per ${j.salary.period}` : "not stated";
  return [
    `Title: ${j.title}`,
    `Company: ${j.company}`,
    `Location: ${j.location ?? "not stated"}${j.remote ? " (remote)" : ""}`,
    `Type: ${j.employmentType.replace("_", " ")}`,
    `Pay: ${salary}`,
    "",
    j.description,
  ].join("\n");
}

export type ClaudeMatcherOptions = { model: string; maxTokens: number; effort?: Effort; maxInputChars?: number };

/** Claude's judgment of fit, on the cheaper model. Same output shape as the keyword matcher. */
export class ClaudeMatcher implements Matcher {
  readonly engine: string;
  constructor(
    private readonly call: StructuredCaller,
    private readonly opts: ClaudeMatcherOptions,
  ) {
    this.engine = `claude:${opts.model}`;
  }

  async match(profile: Profile, job: JobPosting): Promise<MatchResult> {
    const posting = postingForPrompt(job).slice(0, this.opts.maxInputChars ?? 12_000);
    const res = await this.call({
      model: this.opts.model,
      system: MATCH_PROMPT.system,
      user: `<profile>\n${profileForPrompt(profile)}\n</profile>\n\n<posting>\n${posting}\n</posting>`,
      schema: ClaudeMatchOutput,
      maxTokens: this.opts.maxTokens,
      effort: this.opts.effort ?? "low",
      fallbacks: false,
    });
    const out = validateOutput(Strict, res.output);
    const score = Math.round(out.score);
    return {
      score,
      verdict: verdictFor(score),
      summary: out.summary,
      met: out.met,
      missing: out.missing,
      notes: out.notes,
      engine: `claude:${res.model}`,
    };
  }
}
