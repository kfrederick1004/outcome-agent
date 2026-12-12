import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, isoDate, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Remotive's public remote-jobs API. https://github.com/remotive-com/remote-jobs-api
 * Its terms: at most a few requests a day (we make one), link back to the Remotive URL and
 * name Remotive as the source. Every posting keeps its Remotive URL and says "via Remotive".
 * Jobs appear 24 hours after Remotive publishes them.
 */
export const REMOTIVE_URL = "https://remotive.com/api/remote-jobs";
export const REMOTIVE_ATTRIBUTION = "Listed on Remotive (remotive.com).";

const JOB_TYPE: Record<string, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract role",
  freelance: "Contract role (freelance)",
  internship: "Internship",
};

export const RemotiveJobSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  url: z.url(),
  title: z.string().trim().min(1),
  company_name: z.string().trim().min(1),
  category: z.string().nullish(),
  job_type: z.string().nullish(),
  publication_date: z.string().nullish(),
  candidate_required_location: z.string().nullish(),
  salary: z.string().nullish(),
  description: z.string(),
});
export type RemotiveJob = z.infer<typeof RemotiveJobSchema>;

export async function fetchRemotive(opts: { fetchFn?: FetchFn } = {}): Promise<SourceResult> {
  return parseRemotive(await fetchJson(REMOTIVE_URL, "Remotive", opts));
}

export function parseRemotive(body: unknown): SourceResult {
  const parsed = z.looseObject({ jobs: z.array(z.unknown()) }).safeParse(body);
  if (!parsed.success) throw new SourceFetchError("Remotive response has an unexpected shape");
  return normalizeEach(parsed.data.jobs, RemotiveJobSchema, normalizeRemotiveJob);
}

export function normalizeRemotiveJob(job: RemotiveJob): NormalizedPosting {
  const region = job.candidate_required_location?.trim();
  const published = job.publication_date ? isoDate(`${job.publication_date}Z`) : null;
  const facts = factLines([
    job.job_type && JOB_TYPE[job.job_type] && `Employment type: ${JOB_TYPE[job.job_type]}`,
    region && `Candidate location: ${region}`,
    job.salary?.trim() && `Salary: ${job.salary.trim()}`,
    REMOTIVE_ATTRIBUTION,
  ]);
  return {
    externalId: String(job.id),
    url: job.url,
    title: job.title.replace(/\s+/g, " "),
    company: job.company_name,
    location: region ? `Remote | ${region}` : "Remote",
    descriptionText: [htmlToText(job.description), facts].filter(Boolean).join("\n"),
    sourceUpdatedAt: published,
    firstPublishedAt: published,
    raw: job,
  };
}
