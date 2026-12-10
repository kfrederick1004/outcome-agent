import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Himalayas' public remote-jobs API (himalayas.app/api), searched rather than read in bulk: its
 * terms let a personal agent use the documented API but not "collect or republish data in bulk".
 * One page (20 jobs, newest first) per search term, US-eligible roles only, a second apart.
 * Its terms also: use `applicationLink` unchanged for Apply, show a link to the job on Himalayas,
 * and drop jobs once they expire. Postings keep both links and say "via Himalayas"; expired jobs
 * fall out of Today on their own, which only shows recent postings.
 */
export const HIMALAYAS_SEARCH_URL = "https://himalayas.app/jobs/api/search";
export const HIMALAYAS_ATTRIBUTION = "Listed on Himalayas (himalayas.app).";
/** Default searches: the kinds of roles in your profile. sources.yaml can set its own. */
export const HIMALAYAS_DEFAULT_QUERIES = [
  "forward deployed engineer",
  "solutions engineer",
  "integration engineer",
  "implementation engineer",
  "customer engineer",
  "solutions architect",
  "applied ai engineer",
  "sales engineer",
];

const num = z.union([z.number(), z.string()]).transform((v) => Number(v));
export const HimalayasJobSchema = z.looseObject({
  title: z.string().trim().min(1),
  companyName: z.string().trim().min(1),
  guid: z.url(),
  applicationLink: z.url(),
  pubDate: num,
  expiryDate: num.nullish(),
  employmentType: z.string().nullish(),
  seniority: z.array(z.string()).nullish(),
  locationRestrictions: z.array(z.string()).nullish(),
  minSalary: num.nullish(),
  maxSalary: num.nullish(),
  currency: z.string().nullish(),
  salaryPeriod: z.string().nullish(),
  description: z.string().default(""),
});
export type HimalayasJob = z.infer<typeof HimalayasJobSchema>;

export async function fetchHimalayas(
  opts: { fetchFn?: FetchFn; queries?: string[]; pauseMs?: number } = {},
): Promise<SourceResult> {
  const queries = opts.queries?.length ? opts.queries : HIMALAYAS_DEFAULT_QUERIES;
  const result: SourceResult = { postings: [], invalid: [] };
  const seen = new Set<string>();
  for (const [i, q] of queries.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, opts.pauseMs ?? 1000));
    const url = `${HIMALAYAS_SEARCH_URL}?${new URLSearchParams({ q, country: "US", sort: "recent", page: "1" })}`;
    const page = parseHimalayas(await fetchJson(url, "Himalayas", opts));
    result.invalid.push(...page.invalid);
    for (const p of page.postings) {
      if (seen.has(p.externalId)) continue;
      seen.add(p.externalId);
      result.postings.push(p);
    }
  }
  return result;
}

export function parseHimalayas(body: unknown): SourceResult {
  const parsed = z.looseObject({ jobs: z.array(z.unknown()) }).safeParse(body);
  if (!parsed.success) throw new SourceFetchError("Himalayas response has an unexpected shape");
  return normalizeEach(parsed.data.jobs, HimalayasJobSchema, normalizeHimalayasJob);
}

/** "$120,000" for US dollars (what the pay reader looks for), else "CAD 120,000". */
export const money = (n: number, currency: string | null | undefined) =>
  !currency || currency.toUpperCase() === "USD" ? `$${n.toLocaleString("en-US")}` : `${currency.toUpperCase()} ${n.toLocaleString("en-US")}`;

export function normalizeHimalayasJob(job: HimalayasJob): NormalizedPosting | null {
  const now = Date.now();
  if (job.expiryDate && job.expiryDate * 1000 < now) return null; // expired: their terms say drop it
  const where = (job.locationRestrictions ?? []).join(", ");
  const posted = Number.isFinite(job.pubDate) ? new Date(job.pubDate * 1000) : null;
  const pay =
    job.minSalary && job.maxSalary
      ? `${money(job.minSalary, job.currency)} - ${money(job.maxSalary, job.currency)}${job.salaryPeriod === "annual" ? " a year" : job.salaryPeriod ? ` (${job.salaryPeriod})` : ""}`
      : null;
  return {
    externalId: job.guid,
    url: job.guid,
    applyUrl: job.applicationLink,
    title: htmlToText(job.title).replace(/\s+/g, " "),
    company: htmlToText(job.companyName),
    location: where ? `Remote | ${where}` : "Remote | Worldwide",
    descriptionText: [
      htmlToText(job.description),
      factLines([
        job.employmentType && `Employment type: ${/contract/i.test(job.employmentType) ? "Contract role" : job.employmentType}`,
        !!job.seniority?.length && `Seniority: ${job.seniority.join(", ")}`,
        where && `Candidate location: ${where}`,
        pay && `Salary: ${pay}`,
        HIMALAYAS_ATTRIBUTION,
      ]),
    ]
      .filter(Boolean)
      .join("\n"),
    sourceUpdatedAt: posted,
    firstPublishedAt: posted,
    raw: job,
  };
}
