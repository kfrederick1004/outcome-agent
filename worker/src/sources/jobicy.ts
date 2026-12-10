import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, isoDate, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import { money } from "./himalayas";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Jobicy's free remote-jobs API (jobicy.com/jobs-rss-feed), US-eligible jobs, newest first.
 * Its terms: credit Jobicy with a clickable link, keep apply links pointing to the job on Jobicy,
 * don't present the jobs as your own, at most one pass an hour (we make one a day), and mark
 * closed jobs unavailable. Postings keep their Jobicy URL as the link and say "via Jobicy";
 * expired ones are skipped.
 */
export const JOBICY_URL = "https://jobicy.com/api/jobs";
export const JOBICY_ATTRIBUTION = "Listed on Jobicy (jobicy.com).";
/** Pages of 100 to read per run, newest first; stops early at jobs older than MAX_AGE_DAYS. */
const MAX_PAGES = 4;
const MAX_AGE_DAYS = 4;

export const JobicyJobSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  url: z.url(),
  jobTitle: z.string().trim().min(1),
  companyName: z.string().trim().min(1),
  jobGeo: z.string().nullish(),
  jobType: z.array(z.string()).nullish(),
  jobLevel: z.string().nullish(),
  jobIndustry: z.array(z.string()).nullish(),
  jobDescription: z.string().default(""),
  pubDate: z.string().nullish(),
  expiryDate: z.string().nullish(),
  salaryMin: z.number().nullish(),
  salaryMax: z.number().nullish(),
  salaryCurrency: z.string().nullish(),
  salaryPeriod: z.string().nullish(),
});
export type JobicyJob = z.infer<typeof JobicyJobSchema>;

const PageSchema = z.looseObject({ jobs: z.array(z.unknown()), nextCursor: z.string().nullish(), hasMore: z.boolean().nullish() });

export async function fetchJobicy(opts: { fetchFn?: FetchFn; now?: Date } = {}): Promise<SourceResult> {
  const result: SourceResult = { postings: [], invalid: [] };
  const oldest = (opts.now ?? new Date()).getTime() - MAX_AGE_DAYS * 24 * 3600 * 1000;
  let cursor: string | null | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ count: "100", geo: "usa" });
    if (cursor) q.set("cursor", cursor);
    const parsed = PageSchema.safeParse(await fetchJson(`${JOBICY_URL}?${q}`, "Jobicy", opts));
    if (!parsed.success) throw new SourceFetchError("Jobicy response has an unexpected shape");
    const got = normalizeEach(parsed.data.jobs, JobicyJobSchema, normalizeJobicyJob);
    result.postings.push(...got.postings);
    result.invalid.push(...got.invalid);
    const last = got.postings.at(-1)?.firstPublishedAt;
    cursor = parsed.data.nextCursor;
    if (!cursor || !parsed.data.hasMore || (last && last.getTime() < oldest)) break;
  }
  return result;
}

export function parseJobicy(body: unknown): SourceResult {
  const parsed = PageSchema.safeParse(body);
  if (!parsed.success) throw new SourceFetchError("Jobicy response has an unexpected shape");
  return normalizeEach(parsed.data.jobs, JobicyJobSchema, normalizeJobicyJob);
}

export function normalizeJobicyJob(job: JobicyJob): NormalizedPosting | null {
  const expires = job.expiryDate ? isoDate(job.expiryDate) : null;
  if (expires && expires.getTime() < Date.now()) return null; // closed: their terms say don't list it
  const geo = job.jobGeo?.replace(/\s+/g, " ").trim();
  const posted = job.pubDate ? isoDate(job.pubDate) : null;
  const type = job.jobType?.join(", ");
  const pay =
    job.salaryMin && job.salaryMax
      ? `${money(job.salaryMin, job.salaryCurrency)} - ${money(job.salaryMax, job.salaryCurrency)}${job.salaryPeriod === "yearly" ? " a year" : job.salaryPeriod === "hourly" ? " an hour" : ""}`
      : null;
  return {
    externalId: String(job.id),
    url: job.url,
    applyUrl: job.url,
    title: htmlToText(job.jobTitle).replace(/\s+/g, " "),
    company: htmlToText(job.companyName),
    location: geo ? `Remote | ${geo}` : "Remote",
    descriptionText: [
      htmlToText(job.jobDescription),
      factLines([
        type && `Employment type: ${/contract/i.test(type) ? `Contract role (${type})` : type}`,
        job.jobLevel && `Level: ${job.jobLevel}`,
        geo && `Candidate location: ${geo}`,
        pay && `Salary: ${pay}`,
        JOBICY_ATTRIBUTION,
      ]),
    ]
      .filter(Boolean)
      .join("\n"),
    sourceUpdatedAt: posted,
    firstPublishedAt: posted,
    raw: job,
  };
}
