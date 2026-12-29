import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { PROFILE_FACT_KINDS, type SOURCE_TYPES } from "./schema";

const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/, "use lowercase letters, digits and - _ . (for example role-acme-2022)");

export const SENIORITY_LEVELS = ["intern", "junior", "mid", "senior", "staff", "principal", "manager"] as const;
export type SeniorityLevel = (typeof SENIORITY_LEVELS)[number];

/** Structured preferences the local ranker can match exactly. Claude reads them as a fact too. */
export const PreferencesSchema = z.strictObject({
  titles: z.array(z.string().trim().min(1)).default([]),
  seniority: z.array(z.enum(SENIORITY_LEVELS)).default([]),
  /** Where you want to work in person. */
  locations: z.array(z.string().trim().min(1)).default([]),
  /** Places you would accept but would rather not: ranked below `locations`, not ruled out. */
  acceptable_locations: z.array(z.string().trim().min(1)).default([]),
  remote: z.boolean().default(false),
  /** Remote is your first choice: remote postings rank above your preferred cities. Implies remote. */
  prefer_remote: z.boolean().default(false),
  min_base_pay_usd: z.number().int().positive().optional(),
  min_hourly_usd: z.number().positive().optional(),
  avoid: z.array(z.string().trim().min(1)).default([]),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

/** Fact key the structured preferences are stored under. Reserved: profile.yaml facts can't use it. */
export const PREFERENCES_FACT_KEY = "preferences";

export function renderPreferences(p: Preferences): string {
  const parts = [
    p.titles.length && `Target titles: ${p.titles.join(", ")}.`,
    p.seniority.length && `Seniority: ${p.seniority.join(" or ")}.`,
    p.locations.length && `Preferred locations: ${p.locations.join("; ")}.`,
    p.acceptable_locations.length && `Acceptable but less preferred: ${p.acceptable_locations.join("; ")}.`,
    p.prefer_remote ? "Remote: yes, first choice (anywhere)." : `Remote: ${p.remote ? "yes" : "no"}.`,
    p.min_base_pay_usd && `Minimum base pay: $${p.min_base_pay_usd.toLocaleString("en-US")} a year.`,
    p.min_hourly_usd && `Minimum contract rate: $${p.min_hourly_usd}/hour.`,
    p.avoid.length && `Avoid: ${p.avoid.join("; ")}.`,
  ];
  return parts.filter(Boolean).join(" ");
}

/**
 * Your details for application forms, shown in the apply packet for copying. Stored in the
 * settings table, not as profile facts, so they never reach ranking or Claude prompts.
 */
export const ApplicantSchema = z.strictObject({
  name: z.string().trim().min(1).optional(),
  email: z.email().optional(),
  phone: z.string().trim().min(1).optional(),
  /** Where you live, as forms ask for it ("Houston, TX"). */
  location: z.string().trim().min(1).optional(),
  linkedin: z.url().optional(),
  github: z.url().optional(),
  website: z.url().optional(),
  /** As you'd answer "Are you authorized to work in the US?" ("Yes, US citizen"). */
  work_authorization: z.string().trim().min(1).optional(),
  requires_sponsorship: z.boolean().optional(),
  willing_to_relocate: z.boolean().optional(),
  /** "Two weeks after an offer", "Immediately". */
  earliest_start: z.string().trim().min(1).optional(),
  /** Answers you reuse, by question: "How did you hear about us?": "Company careers page". */
  answers: z.record(z.string().trim().min(1), z.string().trim().min(1)).default({}),
});
export type Applicant = z.infer<typeof ApplicantSchema>;
export const APPLICANT_SETTINGS_KEY = "applicant";

export const ProfileFileSchema = z.strictObject({
  preferences: PreferencesSchema.optional(),
  applicant: ApplicantSchema.optional(),
  facts: z
    .array(
      z.strictObject({
        key: slug,
        kind: z.enum(PROFILE_FACT_KINDS),
        content: z.string().trim().min(1),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(1, "add at least one fact"),
  resume_versions: z
    .array(
      z.strictObject({
        label: slug,
        file: z.string().optional(),
        notes: z.string().optional(),
        default: z.boolean().optional(),
      }),
    )
    .default([]),
}).superRefine((profile, ctx) => {
  const dupes = (values: string[]) => values.filter((v, i) => values.indexOf(v) !== i);
  for (const key of new Set(dupes(profile.facts.map((f) => f.key)))) {
    ctx.addIssue({ code: "custom", path: ["facts"], message: `duplicate fact key "${key}"` });
  }
  for (const label of new Set(dupes(profile.resume_versions.map((r) => r.label)))) {
    ctx.addIssue({ code: "custom", path: ["resume_versions"], message: `duplicate resume label "${label}"` });
  }
  if (profile.facts.some((f) => f.key === PREFERENCES_FACT_KEY)) {
    ctx.addIssue({
      code: "custom",
      path: ["facts"],
      message: `"${PREFERENCES_FACT_KEY}" is reserved; put structured preferences under the top-level preferences: section`,
    });
  }
  if (profile.resume_versions.filter((r) => r.default).length > 1) {
    ctx.addIssue({ code: "custom", path: ["resume_versions"], message: "only one resume version can be default" });
  }
});
export type ProfileFile = z.infer<typeof ProfileFileSchema>;

/** Fields every source has. */
const sourceCommon = {
  name: slug,
  /** Company name shown on postings; defaults to the source name. */
  company: z.string().trim().min(1).optional(),
  /** Free-text note, such as approximate headcount ("~150"), for your own pruning. */
  size: z.string().trim().min(1).optional(),
  enabled: z.boolean().default(true),
};

export const SourceEntrySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("greenhouse"), board_token: z.string().min(1), ...sourceCommon }),
  z.strictObject({ type: z.literal("ashby"), board: z.string().min(1), ...sourceCommon }),
  z.strictObject({ type: z.literal("lever"), site: z.string().min(1), ...sourceCommon }),
  // Each posting names its own company, so `company` doesn't apply.
  z.strictObject({ type: z.literal("hn_whos_hiring"), name: slug, size: z.string().optional(), enabled: z.boolean().default(true) }),
  z.strictObject({ type: z.literal("remotive"), name: slug, size: z.string().optional(), enabled: z.boolean().default(true) }),
  z.strictObject({ type: z.literal("remoteok"), name: slug, size: z.string().optional(), enabled: z.boolean().default(true) }),
  z.strictObject({ type: z.literal("jobicy"), name: slug, size: z.string().optional(), enabled: z.boolean().default(true) }),
  // Searched, not read in bulk: one page per query. Leave out `queries` for the defaults.
  z.strictObject({
    type: z.literal("himalayas"),
    name: slug,
    queries: z.array(z.string().trim().min(2)).max(15).optional(),
    size: z.string().optional(),
    enabled: z.boolean().default(true),
  }),
]);
export type SourceEntry = z.infer<typeof SourceEntrySchema>;

export const SourcesFileSchema = z
  .strictObject({ sources: z.array(SourceEntrySchema) })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    for (const s of file.sources) {
      const id = `${s.type}/${s.name}`;
      if (seen.has(id)) ctx.addIssue({ code: "custom", path: ["sources"], message: `duplicate source "${id}"` });
      seen.add(id);
    }
  });
export type SourcesFile = z.infer<typeof SourcesFileSchema>;

/** The `sources.config` JSON the worker reads for each entry. Type-specific keys go in camelCase. */
export function sourceConfig(s: SourceEntry): Record<string, unknown> {
  if (s.type === "hn_whos_hiring" || s.type === "remotive" || s.type === "remoteok" || s.type === "jobicy") return { size: s.size ?? null };
  if (s.type === "himalayas") return { queries: s.queries ?? null, size: s.size ?? null };
  const common = { company: s.company ?? null, size: s.size ?? null };
  switch (s.type) {
    case "greenhouse":
      return { boardToken: s.board_token, ...common };
    case "ashby":
      return { board: s.board, ...common };
    case "lever":
      return { site: s.site, ...common };
  }
}

// SOURCE_TYPES and the union above must list the same types.
type _SameTypes = [SourceEntry["type"]] extends [(typeof SOURCE_TYPES)[number]]
  ? [(typeof SOURCE_TYPES)[number]] extends [SourceEntry["type"]]
    ? true
    : never
  : never;
const _sameTypes: _SameTypes = true;
void _sameTypes;

export class FileValidationError extends Error {
  constructor(file: string, issues: string[]) {
    super(`${file} is not valid:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "FileValidationError";
  }
}

export function parseYamlFile<T>(file: string, text: string, schema: z.ZodType<T>): T {
  let data: unknown;
  try {
    data = parse(text);
  } catch (err) {
    throw new FileValidationError(file, [`YAML syntax: ${(err as Error).message}`]);
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new FileValidationError(
      file,
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}

export function readProfileFile(file: string): ProfileFile {
  return parseYamlFile(file, readFileSync(file, "utf8"), ProfileFileSchema);
}

export function readSourcesFile(file: string): SourcesFile {
  return parseYamlFile(file, readFileSync(file, "utf8"), SourcesFileSchema);
}
