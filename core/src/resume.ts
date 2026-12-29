import { z } from "zod";
import { ClaudeCallError, type StructuredCaller } from "./claude";
import { ProfileSchema, ProfileValidationError, parseProfile, yearsOfExperience, type Profile } from "./profile";
import { RESUME_PROMPT } from "./prompts";

export class ResumeParseError extends Error {
  override name = "ResumeParseError";
}

/** What Claude returns: the profile's shape without the bounds and formats structured outputs can't express. */
const ResumeOutput = z.object({
  name: z.string(),
  headline: z.string(),
  summary: z.string().nullable(),
  contact: z.object({
    email: z.string().nullable(),
    phone: z.string().nullable(),
    location: z.string().nullable(),
    website: z.string().nullable(),
    linkedin: z.string().nullable(),
    github: z.string().nullable(),
  }),
  targetRoles: z.array(z.string()),
  employmentTypes: z.array(z.enum(["full_time", "contract", "part_time"])),
  locations: z.object({ preferred: z.array(z.string()), remote: z.enum(["only", "preferred", "open", "no"]) }),
  skills: z.array(z.string()),
  experience: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      start: z.string(),
      end: z.string().nullable(),
      location: z.string().nullable(),
      highlights: z.array(z.string()),
      skills: z.array(z.string()),
    }),
  ),
  education: z.array(z.object({ school: z.string(), degree: z.string(), year: z.number().nullable() })),
});
type ResumeOutput = z.infer<typeof ResumeOutput>;

const keepIf = <T>(value: T | null | undefined, ok: (v: T) => boolean) => (value != null && ok(value) ? value : undefined);
const isUrl = (s: string) => z.url().safeParse(s).success;
const isEmail = (s: string) => z.email().safeParse(s).success;
const isYm = (s: string) => /^\d{4}(-(0[1-9]|1[0-2]))?$/.test(s);

/** Cleans Claude's extraction into a valid profile: drops malformed fields instead of failing on them. */
export function profileFromExtraction(o: ResumeOutput): Profile {
  const experience = o.experience
    .filter((e) => e.company.trim() && e.title.trim() && isYm(e.start.trim()) && e.highlights.some((h) => h.trim()))
    .map((e) => ({
      company: e.company.trim(),
      title: e.title.trim(),
      start: e.start.trim(),
      end: e.end && isYm(e.end.trim()) ? e.end.trim() : null,
      ...(e.location?.trim() ? { location: e.location.trim() } : {}),
      highlights: e.highlights.map((h) => h.trim()).filter(Boolean),
      skills: e.skills.map((s) => s.trim()).filter(Boolean),
    }));
  const skills = [...new Set([...o.skills, ...experience.flatMap((e) => e.skills)].map((s) => s.trim()).filter(Boolean))];
  const contact = {
    email: keepIf(o.contact.email?.trim(), isEmail),
    phone: keepIf(o.contact.phone?.trim(), (s) => s.length > 3),
    location: keepIf(o.contact.location?.trim(), (s) => s.length > 1),
    website: keepIf(o.contact.website?.trim(), isUrl),
    linkedin: keepIf(o.contact.linkedin?.trim(), isUrl),
    github: keepIf(o.contact.github?.trim(), isUrl),
  };
  const candidate = {
    name: o.name.trim() || "Your name",
    headline: o.headline.trim() || experience[0]?.title || "Job seeker",
    ...(o.summary?.trim() ? { summary: o.summary.trim() } : {}),
    contact: Object.fromEntries(Object.entries(contact).filter(([, v]) => v !== undefined)),
    targetRoles: o.targetRoles.map((r) => r.trim()).filter(Boolean).slice(0, 6),
    employmentTypes: o.employmentTypes.length ? [...new Set(o.employmentTypes)] : ["full_time"],
    locations: { preferred: o.locations.preferred.map((l) => l.trim()).filter(Boolean), remote: o.locations.remote },
    skills,
    experience,
    education: o.education
      .filter((e) => e.school.trim() && e.degree.trim())
      .map((e) => ({ school: e.school.trim(), degree: e.degree.trim(), ...(e.year && e.year > 1950 && e.year < 2100 ? { year: Math.round(e.year) } : {}) })),
  };
  if (candidate.targetRoles.length === 0 && experience[0]) candidate.targetRoles = [experience[0].title];
  try {
    return parseProfile(candidate);
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      throw new ResumeParseError(`The resume didn't give enough to build a profile (${err.issues.slice(0, 3).join("; ")}).`);
    }
    throw err;
  }
}

export const MAX_RESUME_CHARS = 12_000;

/** Turns pasted resume text into a validated profile with Claude. */
export async function profileFromResume(
  text: string,
  call: StructuredCaller,
  opts: { model: string; maxTokens: number },
): Promise<Profile> {
  const resume = text.trim();
  if (resume.length < 200) throw new ResumeParseError("Paste the whole resume: it needs your jobs and what you did in them.");
  const res = await call({
    model: opts.model,
    system: RESUME_PROMPT.system,
    user: `<resume>\n${resume.slice(0, MAX_RESUME_CHARS)}\n</resume>`,
    schema: ResumeOutput,
    maxTokens: opts.maxTokens,
    effort: "low",
    fallbacks: false,
  });
  const parsed = ResumeOutput.safeParse(res.output);
  if (!parsed.success) throw new ClaudeCallError("Claude's profile didn't match the expected shape.", "invalid");
  return profileFromExtraction(parsed.data);
}

// ---------------------------------------------------------------------------------------------
// Free fallback: a plain-text reader for when Claude is unavailable. Rougher, but it never fails
// silently: anything it can't find stays empty, and the profile is still validated.

const SKILL_LABELS = [
  "TypeScript", "JavaScript", "React", "Next.js", "Vue", "Angular", "Node.js", "PostgreSQL", "MySQL", "SQL", "Python", "Go",
  "Java", "Ruby", "Rails", "PHP", "C#", ".NET", "AWS", "GCP", "Azure", "Docker", "Kubernetes", "Terraform", "GraphQL",
  "REST APIs", "CI/CD", "Testing", "Figma", "Sketch", "Prototyping", "User Research", "Usability Testing", "Design Systems",
  "Accessibility", "Wireframing", "Interaction Design", "dbt", "Snowflake", "BigQuery", "Looker", "Tableau", "Power BI",
  "Airflow", "Spark", "Excel", "Salesforce", "HubSpot", "Data Modeling", "ETL", "Machine Learning", "PyTorch",
  "Product Management", "Agile", "SEO", "Copywriting",
];
const labelPattern = (label: string) =>
  new RegExp(`(^|[^a-z0-9])${label.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\\\.js$/, "(?:\\.js|js)?")}($|[^a-z0-9])`, "i");

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", sept: "09", oct: "10", nov: "11", dec: "12",
};
const DATE = String.raw`(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{1,2}\/\d{4}|\d{4}-\d{2}|\d{4})`;
const RANGE = new RegExp(`(${DATE})\\s*(?:-|–|—|to)\\s*(${DATE}|present|current|now)`, "i");

function toYm(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (/present|current|now/.test(s)) return null;
  let m = /^([a-z]+)\.?\s+(\d{4})$/.exec(s);
  if (m) return `${m[2]}-${MONTHS[m[1]!.slice(0, 4)] ?? MONTHS[m[1]!.slice(0, 3)] ?? "01"}`;
  m = /^(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[2]}-${m[1]!.padStart(2, "0")}`;
  if (/^\d{4}-\d{2}$/.test(s) || /^\d{4}$/.test(s)) return s;
  return null;
}

function splitTitleCompany(text: string): { title: string; company: string } {
  const t = text.replace(/[|•·]\s*$/, "").trim();
  const at = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(t);
  if (at) return { title: at[1]!.trim(), company: at[2]!.trim() };
  const parts = t.split(/\s*(?:,|\||—|–| - )\s*/).filter(Boolean);
  if (parts.length >= 2) return { title: parts[0]!, company: parts[1]! };
  return { title: t || "Role", company: "Company" };
}

/** Reads a resume without Claude: contact lines, known skills, and jobs from their date ranges. */
export function profileFromResumeText(text: string, now = new Date()): Profile {
  const resume = text.replace(/\r\n?/g, "\n").trim();
  if (resume.length < 200) throw new ResumeParseError("Paste the whole resume: it needs your jobs and what you did in them.");
  const lines = resume.split("\n").map((l) => l.trim()).filter(Boolean);
  const name = lines.find((l) => /^[A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+){1,3}$/.test(l)) ?? "Your name";
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(resume)?.[0];
  const linkedin = /https?:\/\/(?:www\.)?linkedin\.com\/[^\s)]+/i.exec(resume)?.[0];
  const github = /https?:\/\/(?:www\.)?github\.com\/[^\s)]+/i.exec(resume)?.[0];

  const experience: Profile["experience"] = [];
  let current: (Profile["experience"][number] & { highlights: string[] }) | null = null;
  lines.forEach((line, i) => {
    const range = RANGE.exec(line);
    if (range) {
      const start = toYm(range[1]!);
      if (!start) return;
      const before = line.slice(0, range.index).replace(/[,(|–—-]\s*$/, "").trim();
      const label = before.length > 3 ? before : lines[i - 1] ?? "";
      const { title, company } = splitTitleCompany(label);
      current = { company, title, start, end: toYm(range[2]!), highlights: [], skills: [] };
      experience.push(current);
      return;
    }
    const bullet = /^[-•*·▪]\s+(.+)$/.exec(line);
    if (bullet && current) current.highlights.push(bullet[1]!.trim());
  });
  const jobs = experience.filter((e) => e.highlights.length > 0);
  if (jobs.length === 0) {
    throw new ResumeParseError(
      "Couldn't find jobs with dates and bullet points in this resume. Try a sample profile, or format each job as \"Title at Company, Jan 2020 – Present\" followed by bullet points.",
    );
  }
  const skills = SKILL_LABELS.filter((label) => labelPattern(label).test(resume));
  for (const job of jobs) job.skills = SKILL_LABELS.filter((label) => labelPattern(label).test(job.highlights.join(" ")));
  const years = Math.round(yearsOfExperience({ experience: jobs }, now));
  return ProfileSchema.parse({
    name,
    headline: `${jobs[0]!.title} with ${years} years of experience`,
    contact: Object.fromEntries(Object.entries({ email, linkedin, github }).filter(([, v]) => v !== undefined)),
    targetRoles: [...new Set(jobs.slice(0, 2).map((j) => j.title))],
    skills: skills.length ? skills : [jobs[0]!.title],
    experience: jobs,
  });
}
