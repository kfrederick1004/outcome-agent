import { z } from "zod";
import { htmlToText } from "../text";
import { JobPostingSchema, type FetchFn, type JobPosting, type JobSource } from "./types";
import { SAMPLE_JOBS } from "../samples/jobs";

export class JobInputError extends Error {
  override name = "JobInputError";
}

export type JobUrl =
  | { kind: "greenhouse"; board: string; id: string }
  | { kind: "lever"; site: string; id: string }
  | { kind: "ashby"; board: string; id: string }
  | { kind: "linkedin" }
  | { kind: "web"; url: URL };

/** Recognizes job-board links that have a public API, so they can be read without scraping. */
export function classifyJobUrl(raw: string): JobUrl {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new JobInputError("That doesn't look like a link. Paste a full URL starting with https://, or paste the posting text.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new JobInputError("Only http and https links are supported.");
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return { kind: "linkedin" };
  if (host.endsWith("greenhouse.io")) {
    const jobs = parts.indexOf("jobs");
    const gh = url.searchParams.get("gh_jid");
    if (jobs > 0 && parts[jobs + 1]) return { kind: "greenhouse", board: parts[jobs - 1]!, id: parts[jobs + 1]! };
    if (gh && url.searchParams.get("for")) return { kind: "greenhouse", board: url.searchParams.get("for")!, id: gh };
  }
  if (host === "jobs.lever.co" && parts.length >= 2) return { kind: "lever", site: parts[0]!, id: parts[1]! };
  if (host === "jobs.ashbyhq.com" && parts.length >= 2) return { kind: "ashby", board: parts[0]!, id: parts[1]! };
  return { kind: "web", url };
}

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 5_000;

async function fetchText(fetchFn: FetchFn, url: string, what: string): Promise<string> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: { "user-agent": "OutcomeAgent/1.0 (job posting reader)", accept: "application/json, text/html;q=0.9" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new JobInputError(`Couldn't reach ${what}. Paste the posting text instead.`);
  }
  if (!res.ok) throw new JobInputError(`${what} answered ${res.status}. Check the link, or paste the posting text instead.`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new JobInputError("That page is too large to read. Paste the posting text instead.");
  return text;
}

const GreenhouseJob = z.looseObject({
  title: z.string().min(1),
  content: z.string().default(""),
  absolute_url: z.string().nullish(),
  location: z.looseObject({ name: z.string().nullish() }).nullish(),
  company_name: z.string().nullish(),
  updated_at: z.string().nullish(),
});
const LeverJob = z.looseObject({
  text: z.string().min(1),
  hostedUrl: z.string().nullish(),
  description: z.string().nullish(),
  lists: z.array(z.looseObject({ text: z.string(), content: z.string() })).nullish(),
  additional: z.string().nullish(),
  categories: z.looseObject({ location: z.string().nullish(), commitment: z.string().nullish() }).nullish(),
  workplaceType: z.string().nullish(),
  createdAt: z.number().nullish(),
});
const AshbyBoard = z.looseObject({
  jobs: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string(),
      location: z.string().nullish(),
      isRemote: z.boolean().nullish(),
      employmentType: z.string().nullish(),
      descriptionHtml: z.string().nullish(),
      jobUrl: z.string().nullish(),
      publishedAt: z.string().nullish(),
    }),
  ),
});

const titleCase = (slug: string) => slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function parseJson<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new JobInputError(`${what} didn't return job data. Paste the posting text instead.`);
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new JobInputError(`${what} returned data in an unexpected shape. Paste the posting text instead.`);
  return result.data;
}

/** Reads one posting from a link: a board's public API where there is one, otherwise the page text. */
export async function jobFromUrl(raw: string, fetchFn: FetchFn): Promise<JobPosting> {
  const target = classifyJobUrl(raw);
  switch (target.kind) {
    case "linkedin":
      throw new JobInputError(
        "LinkedIn links aren't read automatically (LinkedIn doesn't allow it). Copy the posting text from LinkedIn and paste it instead.",
      );
    case "greenhouse": {
      const api = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.board)}/jobs/${encodeURIComponent(target.id)}`;
      const job = parseJson(GreenhouseJob, await fetchText(fetchFn, api, "Greenhouse"), "Greenhouse");
      const description = htmlToText(htmlToText(job.content)); // Greenhouse escapes its HTML once.
      return finish({
        id: `greenhouse-${target.board}-${target.id}`,
        title: job.title,
        company: job.company_name ?? titleCase(target.board),
        location: job.location?.name ?? null,
        description,
        url: job.absolute_url ?? raw,
        source: "Greenhouse",
        postedAt: job.updated_at ?? null,
      });
    }
    case "lever": {
      const api = `https://api.lever.co/v0/postings/${encodeURIComponent(target.site)}/${encodeURIComponent(target.id)}?mode=json`;
      const job = parseJson(LeverJob, await fetchText(fetchFn, api, "Lever"), "Lever");
      const html = [job.description ?? "", ...(job.lists ?? []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`), job.additional ?? ""].join("\n");
      return finish({
        id: `lever-${target.site}-${target.id}`,
        title: job.text,
        company: titleCase(target.site),
        location: job.categories?.location ?? null,
        description: htmlToText(html),
        url: job.hostedUrl ?? raw,
        source: "Lever",
        postedAt: job.createdAt ? new Date(job.createdAt).toISOString() : null,
        remoteHint: job.workplaceType === "remote",
        typeHint: job.categories?.commitment ?? null,
      });
    }
    case "ashby": {
      const api = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(target.board)}?includeCompensation=true`;
      const board = parseJson(AshbyBoard, await fetchText(fetchFn, api, "Ashby"), "Ashby");
      const job = board.jobs.find((j) => j.id === target.id);
      if (!job) throw new JobInputError("That Ashby posting is no longer listed. It may have closed.");
      return finish({
        id: `ashby-${target.board}-${target.id}`,
        title: job.title,
        company: titleCase(target.board),
        location: job.location ?? null,
        description: htmlToText(job.descriptionHtml ?? ""),
        url: job.jobUrl ?? raw,
        source: "Ashby",
        postedAt: job.publishedAt ?? null,
        remoteHint: job.isRemote ?? undefined,
        typeHint: job.employmentType ?? null,
      });
    }
    case "web": {
      const html = await fetchText(fetchFn, target.url.toString(), target.url.hostname);
      const title = /<title[^>]*>([^<]{3,200})<\/title>/i.exec(html)?.[1]?.trim();
      const text = htmlToText(html.replace(/<(nav|header|footer|form)\b[\s\S]*?<\/\1>/gi, ""));
      if (text.length < 200) {
        throw new JobInputError("That page didn't have readable posting text (it may need JavaScript). Paste the posting text instead.");
      }
      return jobFromText(text, { url: target.url.toString(), title: title ? htmlToText(title) : undefined, source: target.url.hostname });
    }
  }
}

const SALARY = /\$\s?(\d{2,3}(?:,\d{3})*(?:\.\d+)?)\s*(k)?\s*(?:-|–|—|to)\s*\$?\s?(\d{2,3}(?:,\d{3})*(?:\.\d+)?)\s*(k)?(\s*(?:\/\s*h(?:ou)?r|per hour|an hour|hourly))?/i;

/** Pay range as stated in the text, if any. */
export function parseSalary(text: string): JobPosting["salary"] {
  const m = SALARY.exec(text);
  if (!m) return null;
  const num = (s: string, k?: string) => Number(s.replace(/,/g, "")) * (k ? 1000 : 1);
  const min = num(m[1]!, m[2] ?? m[4]);
  const max = num(m[3]!, m[4]);
  if (!(min > 0 && max >= min)) return null;
  const hourly = Boolean(m[5]) || max < 1000;
  return { min, max, period: hourly ? "hour" : "year" };
}

function employmentType(text: string, hint?: string | null): JobPosting["employmentType"] {
  const t = `${hint ?? ""} ${text}`.toLowerCase();
  if (/\b(contract|contractor|freelance|1099|per hour|hourly)\b/.test(t)) return "contract";
  if (/\bpart[- ]time\b/.test(t)) return "part_time";
  if (/\b(full[- ]time|salaried|base salary|equity|benefits)\b/.test(t)) return "full_time";
  return "unknown";
}

function finish(p: {
  id: string;
  title: string;
  company: string;
  location: string | null;
  description: string;
  url: string | null;
  source: string;
  postedAt: string | null;
  remoteHint?: boolean;
  typeHint?: string | null;
}): JobPosting {
  if (p.description.trim().length < 40) throw new JobInputError("The posting has almost no text to match against.");
  const remote = p.remoteHint ?? /\bremote\b/i.test(`${p.location ?? ""} ${p.description.slice(0, 600)}`);
  return JobPostingSchema.parse({
    id: p.id,
    title: p.title.slice(0, 200),
    company: p.company.slice(0, 120),
    location: p.location,
    remote,
    employmentType: employmentType(p.description, p.typeHint),
    salary: parseSalary(p.description),
    url: p.url,
    description: p.description,
    contact: null,
    source: p.source,
    postedAt: p.postedAt,
  });
}

function hashId(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Builds a posting from pasted text: the first short line is the title unless one is given. */
export function jobFromText(raw: string, opts: { title?: string; company?: string; url?: string; source?: string } = {}): JobPosting {
  const text = raw.replace(/\r\n?/g, "\n").replace(/^[ \t]*[•*·▪]\s*/gm, "- ").trim();
  if (text.length < 80) throw new JobInputError("Paste the whole posting, including its requirements.");
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? "Pasted posting";
  const title = opts.title ?? (first.length <= 120 ? first : "Pasted posting");
  const at = /\bat\s+([A-Z][\w&.\- ]{1,60})$/.exec(title);
  const companyLine = /^(?:company|about)\s*[:-]\s*(.{2,60})$/im.exec(text)?.[1];
  const location = /^(?:location)\s*[:-]\s*(.{2,80})$/im.exec(text)?.[1] ?? (/\bremote\b/i.test(text.slice(0, 800)) ? "Remote" : null);
  return finish({
    id: `pasted-${hashId(text)}`,
    title: at ? title.slice(0, at.index).trim() || title : title,
    company: opts.company ?? at?.[1]?.trim() ?? companyLine?.trim() ?? "Unknown company",
    location,
    description: opts.title || first.length > 120 ? text : lines.slice(1).join("\n") || text,
    url: opts.url ?? null,
    source: opts.source ?? "Pasted",
    postedAt: null,
  });
}

/** The demo's fifteen fictional postings. */
export class SampleJobsSource implements JobSource {
  readonly id = "sample";
  readonly label = "Sample jobs";
  async fetchJobs(): Promise<JobPosting[]> {
    return SAMPLE_JOBS;
  }
}

/** One posting a person pasted, as a link or as text. */
export class PastedJobSource implements JobSource {
  readonly id = "pasted";
  readonly label = "Pasted posting";
  constructor(
    private readonly input: { url?: string; text?: string },
    private readonly fetchFn: FetchFn = fetch,
  ) {}
  async fetchJobs(): Promise<JobPosting[]> {
    if (this.input.text?.trim()) return [jobFromText(this.input.text, { url: this.input.url })];
    if (this.input.url?.trim()) return [await jobFromUrl(this.input.url, this.fetchFn)];
    throw new JobInputError("Paste a job link or the posting text.");
  }
}
