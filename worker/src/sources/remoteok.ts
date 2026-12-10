import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, isoDate, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Remote OK's public API: about 100 of the newest remote jobs, all remote.
 * Its terms (the first element of the response, and remoteok.com/legal): link back to the job's
 * URL on Remote OK and name Remote OK as the source; don't use its logo. Every posting keeps its
 * Remote OK URL as the link and apply link, and says "via Remote OK". We make one request a day.
 */
export const REMOTEOK_URL = "https://remoteok.com/api";
export const REMOTEOK_ATTRIBUTION = "Listed on Remote OK (remoteok.com).";

export const RemoteOkJobSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  url: z.url(),
  position: z.string().trim().min(1),
  company: z.string().trim().min(1),
  date: z.string().nullish(),
  location: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  salary_min: z.number().nullish(),
  salary_max: z.number().nullish(),
  description: z.string().default(""),
});
export type RemoteOkJob = z.infer<typeof RemoteOkJobSchema>;

export async function fetchRemoteOk(opts: { fetchFn?: FetchFn } = {}): Promise<SourceResult> {
  return parseRemoteOk(await fetchJson(REMOTEOK_URL, "Remote OK", opts));
}

export function parseRemoteOk(body: unknown): SourceResult {
  const parsed = z.array(z.unknown()).safeParse(body);
  if (!parsed.success) throw new SourceFetchError("Remote OK response has an unexpected shape");
  // The first element is the legal notice, not a job.
  const jobs = parsed.data.filter((j) => !(j && typeof j === "object" && "legal" in j));
  return normalizeEach(jobs, RemoteOkJobSchema, normalizeRemoteOkJob);
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

export function normalizeRemoteOkJob(job: RemoteOkJob): NormalizedPosting {
  const region = job.location?.trim();
  const posted = job.date ? isoDate(job.date) : null;
  const pay = job.salary_min && job.salary_max ? `${usd(job.salary_min)} - ${usd(job.salary_max)} a year` : null;
  return {
    externalId: String(job.id),
    url: job.url,
    applyUrl: job.url,
    title: htmlToText(job.position).replace(/\s+/g, " "),
    company: htmlToText(job.company),
    location: region ? `Remote | ${region}` : "Remote",
    descriptionText: [
      htmlToText(job.description),
      factLines([region && `Candidate location: ${region}`, pay && `Salary: ${pay}`, REMOTEOK_ATTRIBUTION]),
    ]
      .filter(Boolean)
      .join("\n"),
    sourceUpdatedAt: posted,
    firstPublishedAt: posted,
    raw: job,
  };
}
