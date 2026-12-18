import { z } from "zod";
import { validateOutput, type Effort, type StructuredCaller } from "../claude";
import type { JobPosting } from "../jobs/types";
import { postingForPrompt, profileForPrompt } from "../match/claude";
import type { MatchResult } from "../match/types";
import type { Profile } from "../profile";
import { DRAFT_PROMPT } from "../prompts";

export const DraftSchema = z.strictObject({
  /** The contact the posting names. The demo never looks anyone up and never sends. */
  to: z.strictObject({ name: z.string(), title: z.string() }).nullable(),
  subject: z.string().min(1),
  body: z.string().min(1),
  /** Resume bullets rewritten for this posting. */
  bullets: z.array(z.string().min(1)).min(1).max(6),
  engine: z.string().min(1),
});
export type Draft = z.infer<typeof DraftSchema>;

export interface Drafter {
  readonly engine: string;
  draft(profile: Profile, job: JobPosting, match: MatchResult): Promise<Draft>;
}

export const TEMPLATE_ENGINE = "template";

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** Free drafts built from the match: the strongest evidence leads the email and the bullets. */
export class TemplateDrafter implements Drafter {
  readonly engine = TEMPLATE_ENGINE;

  async draft(profile: Profile, job: JobPosting, match: MatchResult): Promise<Draft> {
    return this.draftSync(profile, job, match);
  }

  draftSync(profile: Profile, job: JobPosting, match: MatchResult): Draft {
    const highlights = profile.experience.flatMap((e) => e.highlights.map((h) => ({ h, where: `${e.title} at ${e.company}` })));
    const cited = match.met.map((m) => highlights.find((x) => x.h === m.evidence)).filter((x): x is NonNullable<typeof x> => !!x);
    const unique = [...new Map([...cited, ...highlights].map((x) => [x.h, x])).values()];
    const bullets = unique.slice(0, 4).map((x) => sentence(x.h));

    const greeting = job.contact ? `Hi ${firstName(job.contact.name)},` : "Hi there,";
    const strongest = cited.slice(0, 2);
    const proof = strongest.length
      ? `Most relevant to what you're looking for: I ${strongest.map((x) => lowerFirst(x.h).replace(/\.$/, "")).join(", and I ")}.`
      : `I've spent the last few years as ${profile.experience[0] ? `${profile.experience[0].title} at ${profile.experience[0].company}` : "a practitioner in this field"}.`;
    const met = match.met
      .map((m) => m.requirement.replace(/\.$/, ""))
      .filter((r) => !/\byears?\b/i.test(r) && r.length < 70)
      .slice(0, 2);
    const fit = met.length ? ` You're looking for ${met.map(lowerFirst).join(" and ")}, which is the work I do.` : "";
    const body = [
      greeting,
      "",
      `I'm ${profile.name}, ${lowerFirst(profile.headline)}. I'm interested in the ${job.title} role at ${job.company}.${fit}`,
      "",
      proof,
      "",
      "Would you be open to a 20-minute conversation in the next week or two? I'm happy to share more about any of this.",
      "",
      "Thanks,",
      firstName(profile.name),
    ].join("\n");
    return { to: job.contact, subject: `${job.title} at ${job.company}: ${profile.name}`.slice(0, 90), body, bullets, engine: this.engine };
  }
}

const ClaudeDraftOutput = z.object({ subject: z.string(), body: z.string(), bullets: z.array(z.string()) });
const Strict = z.strictObject({
  subject: z.string().trim().min(1).max(140),
  body: z.string().trim().min(40).max(3000),
  bullets: z.array(z.string().trim().min(1).max(400)).min(1).max(6),
});

export type ClaudeDrafterOptions = { model: string; maxTokens: number; effort?: Effort; maxInputChars?: number };

/** Drafts with the stronger model, with server-side refusal fallbacks on. */
export class ClaudeDrafter implements Drafter {
  readonly engine: string;
  constructor(
    private readonly call: StructuredCaller,
    private readonly opts: ClaudeDrafterOptions,
  ) {
    this.engine = `claude:${opts.model}`;
  }

  async draft(profile: Profile, job: JobPosting, match: MatchResult): Promise<Draft> {
    const analysis = JSON.stringify({ score: match.score, met: match.met, missing: match.missing }, null, 1);
    const contact = job.contact ? `${job.contact.name}, ${job.contact.title}` : "none named";
    const res = await this.call({
      model: this.opts.model,
      system: DRAFT_PROMPT.system,
      user: [
        `<profile>\n${profileForPrompt(profile)}\nName: ${profile.name}\n</profile>`,
        `<posting>\n${postingForPrompt(job).slice(0, this.opts.maxInputChars ?? 12_000)}\n</posting>`,
        `<match>\n${analysis}\n</match>`,
        `<contact>${contact}</contact>`,
      ].join("\n\n"),
      schema: ClaudeDraftOutput,
      maxTokens: this.opts.maxTokens,
      effort: this.opts.effort ?? "medium",
      fallbacks: true,
    });
    const out = validateOutput(Strict, res.output);
    return { to: job.contact, subject: out.subject, body: out.body, bullets: out.bullets, engine: `claude:${res.model}` };
  }
}
