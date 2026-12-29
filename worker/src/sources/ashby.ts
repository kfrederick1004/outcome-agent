import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, isoDate, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Ashby public Job Posting API: one unauthenticated GET per board.
 * https://developers.ashbyhq.com/docs/public-job-posting-api
 * `board` is the name in the company's jobs URL: jobs.ashbyhq.com/<board>.
 */
export const ashbyBoardUrl = (board: string) =>
  `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}?includeCompensation=true`;

const EMPLOYMENT: Record<string, string> = {
  FullTime: "Full-time",
  PartTime: "Part-time",
  Intern: "Internship",
  Contract: "Contract role",
  Temporary: "Contract role",
};

export const AshbyJobSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  jobUrl: z.url(),
  applyUrl: z.url().nullish(),
  location: z.string().nullish(),
  secondaryLocations: z.array(z.looseObject({ location: z.string().nullish() })).nullish(),
  isRemote: z.boolean().nullish(),
  workplaceType: z.string().nullish(),
  employmentType: z.string().nullish(),
  isListed: z.boolean().nullish(),
  publishedAt: z.string().nullish(),
  descriptionHtml: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  compensation: z
    .looseObject({
      compensationTierSummary: z.string().nullish(),
      scrapeableCompensationSalarySummary: z.string().nullish(),
    })
    .nullish(),
});
export type AshbyJob = z.infer<typeof AshbyJobSchema>;

const AshbyBoardSchema = z.looseObject({ jobs: z.array(z.unknown()) });

export async function fetchAshbyBoard(
  board: string,
  opts: { fetchFn?: FetchFn; company: string },
): Promise<SourceResult> {
  const body = await fetchJson(ashbyBoardUrl(board), `Ashby board "${board}"`, opts);
  return parseAshbyBoard(body, opts.company);
}

export function parseAshbyBoard(body: unknown, company: string): SourceResult {
  const board = AshbyBoardSchema.safeParse(body);
  if (!board.success) throw new SourceFetchError(`Ashby response has an unexpected shape: ${board.error.issues[0]?.message}`);
  return normalizeEach(board.data.jobs, AshbyJobSchema, (job) => normalizeAshbyJob(job, company));
}

export function normalizeAshbyJob(job: AshbyJob, company: string): NormalizedPosting | null {
  if (job.isListed === false) return null;
  const places = [job.location, ...(job.secondaryLocations ?? []).map((l) => l.location)]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p);
  const remote = job.isRemote || job.workplaceType === "Remote";
  const location = [remote ? "Remote" : job.workplaceType === "Hybrid" ? "Hybrid" : null, ...new Set(places)]
    .filter(Boolean)
    .join(" | ");
  const pay = job.compensation?.compensationTierSummary ?? job.compensation?.scrapeableCompensationSalarySummary;
  const body = job.descriptionHtml ? htmlToText(job.descriptionHtml) : (job.descriptionPlain ?? "").trim();
  const facts = factLines([
    job.employmentType && EMPLOYMENT[job.employmentType] && `Employment type: ${EMPLOYMENT[job.employmentType]}`,
    job.workplaceType && `Workplace: ${job.workplaceType}`,
    pay && `Compensation: ${pay}`,
  ]);
  const published = job.publishedAt ? isoDate(job.publishedAt) : null;
  return {
    externalId: job.id,
    url: job.jobUrl,
    applyUrl: job.applyUrl ?? null,
    title: job.title.replace(/\s+/g, " "),
    company,
    location: location || null,
    descriptionText: [body, facts].filter(Boolean).join("\n"),
    sourceUpdatedAt: published,
    firstPublishedAt: published,
    raw: job,
  };
}
