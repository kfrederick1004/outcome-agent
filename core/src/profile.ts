import { z } from "zod";

/** "2021-03" or "2021". */
const yearMonth = z
  .string()
  .trim()
  .regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/, "use YYYY-MM or YYYY");

export const REMOTE_PREFERENCES = ["only", "preferred", "open", "no"] as const;
export type RemotePreference = (typeof REMOTE_PREFERENCES)[number];

export const EMPLOYMENT_KINDS = ["full_time", "contract", "part_time"] as const;
export type EmploymentKind = (typeof EMPLOYMENT_KINDS)[number];

export const SENIORITY = ["junior", "mid", "senior", "staff", "principal", "lead"] as const;

export const ExperienceSchema = z.strictObject({
  company: z.string().trim().min(1),
  title: z.string().trim().min(1),
  start: yearMonth,
  /** null while it's your current role. */
  end: yearMonth.nullable(),
  location: z.string().trim().min(1).optional(),
  /** One accomplishment per line, as you'd write it on a resume. */
  highlights: z.array(z.string().trim().min(1)).min(1),
  skills: z.array(z.string().trim().min(1)).default([]),
});
export type Experience = z.infer<typeof ExperienceSchema>;

export const ContactSchema = z.strictObject({
  email: z.email().optional(),
  phone: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  website: z.url().optional(),
  linkedin: z.url().optional(),
  github: z.url().optional(),
});

/**
 * Everything the agent knows about one job seeker. This is data, never code: a self-hosted
 * profile lives in a gitignored file, and the demo's samples are fictional people.
 */
export const ProfileSchema = z.strictObject({
  name: z.string().trim().min(1),
  /** One line: "Full-stack engineer, 8 years in B2B SaaS". */
  headline: z.string().trim().min(1),
  summary: z.string().trim().min(1).optional(),
  contact: ContactSchema.default({}),
  targetRoles: z.array(z.string().trim().min(1)).min(1),
  seniority: z.array(z.enum(SENIORITY)).default([]),
  employmentTypes: z.array(z.enum(EMPLOYMENT_KINDS)).min(1).default(["full_time"]),
  locations: z
    .strictObject({
      /** Cities you'd work from in person: "Austin, TX". */
      preferred: z.array(z.string().trim().min(1)).default([]),
      /** only: remote roles only. preferred: remote first. open: either. no: in person only. */
      remote: z.enum(REMOTE_PREFERENCES).default("open"),
    })
    .default({ preferred: [], remote: "open" }),
  salaryFloor: z
    .strictObject({
      annualUsd: z.number().int().positive().optional(),
      hourlyUsd: z.number().positive().optional(),
    })
    .default({}),
  skills: z.array(z.string().trim().min(1)).min(1),
  experience: z.array(ExperienceSchema).min(1),
  education: z
    .array(
      z.strictObject({
        school: z.string().trim().min(1),
        degree: z.string().trim().min(1),
        year: z.number().int().min(1950).max(2100).optional(),
      }),
    )
    .default([]),
  /** Phrases that make a posting a bad fit: "security clearance", "people manager". */
  avoid: z.array(z.string().trim().min(1)).default([]),
});
export type Profile = z.infer<typeof ProfileSchema>;
export type ProfileInput = z.input<typeof ProfileSchema>;

export class ProfileValidationError extends Error {
  override name = "ProfileValidationError";
  constructor(readonly issues: string[]) {
    super(`Profile is not valid:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
  }
}

/** Validates unknown data as a profile and returns readable issues instead of a Zod error. */
export function parseProfile(data: unknown): Profile {
  const result = ProfileSchema.safeParse(data);
  if (!result.success) {
    throw new ProfileValidationError(result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  }
  return result.data;
}

function monthIndex(ym: string): number {
  const [y, m] = ym.split("-");
  return Number(y) * 12 + (m ? Number(m) - 1 : 0);
}

/** Total years of experience, counting overlapping roles once. */
export function yearsOfExperience(profile: Pick<Profile, "experience">, now = new Date()): number {
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const spans = profile.experience
    .map((e) => [monthIndex(e.start), e.end ? monthIndex(e.end) : current] as const)
    .sort((a, b) => a[0] - b[0]);
  let months = 0;
  let reach = -Infinity;
  for (const [start, end] of spans) {
    const from = Math.max(start, reach);
    if (end > from) months += end - from;
    reach = Math.max(reach, end);
  }
  return Math.round((months / 12) * 10) / 10;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "") || "item";

/**
 * Converts a profile into the fact-based `profile.yaml` format the worker's daily pipeline
 * reads (see db/src/profile-file.ts), so a profile made by `pnpm run init` works end to end.
 * Contact details go to `applicant:`, which never reaches ranking or Claude.
 */
export function toProfileFile(p: Profile) {
  const facts: { key: string; kind: string; content: string; metadata?: Record<string, unknown> }[] = [];
  const used = new Set<string>();
  const key = (base: string) => {
    let k = slugify(base);
    for (let i = 2; used.has(k); i++) k = `${slugify(base)}-${i}`;
    used.add(k);
    return k;
  };
  facts.push({ key: key("summary"), kind: "summary", content: p.summary ? `${p.headline}. ${p.summary}` : p.headline });
  for (const e of p.experience) {
    const when = `${e.start.slice(0, 4)}-${e.end ? e.end.slice(0, 4) : "present"}`;
    const skills = e.skills.length ? ` Used ${e.skills.join(", ")}.` : "";
    facts.push({
      key: key(`role-${e.company}-${e.title}`),
      kind: "role",
      content: `${e.title} at ${e.company} (${when}).${skills}`,
      metadata: { start: e.start, end: e.end },
    });
    for (const h of e.highlights) {
      facts.push({ key: key(`achievement-${e.company}-${h.split(" ").slice(0, 4).join(" ")}`), kind: "achievement", content: `${h} (${e.title} at ${e.company})` });
    }
  }
  for (const s of p.skills) facts.push({ key: key(`skill-${s}`), kind: "skill", content: `Skilled in ${s}.` });
  for (const ed of p.education) {
    facts.push({ key: key(`education-${ed.school}`), kind: "education", content: `${ed.degree}, ${ed.school}${ed.year ? ` (${ed.year})` : ""}.` });
  }

  const remote = p.locations.remote;
  const contact = p.contact;
  const applicant = Object.fromEntries(
    Object.entries({
      name: p.name,
      email: contact.email,
      phone: contact.phone,
      location: contact.location,
      linkedin: contact.linkedin,
      github: contact.github,
      website: contact.website,
    }).filter(([, v]) => v !== undefined),
  );

  return {
    preferences: {
      titles: p.targetRoles.map((t) => t.toLowerCase()),
      seniority: p.seniority.map((s) => (s === "lead" ? "staff" : s)),
      locations: p.locations.preferred,
      acceptable_locations: [],
      remote: remote !== "no",
      prefer_remote: remote === "only" || remote === "preferred",
      ...(p.salaryFloor.annualUsd ? { min_base_pay_usd: p.salaryFloor.annualUsd } : {}),
      ...(p.salaryFloor.hourlyUsd ? { min_hourly_usd: p.salaryFloor.hourlyUsd } : {}),
      avoid: p.avoid,
    },
    applicant,
    facts,
    resume_versions: [],
  };
}
