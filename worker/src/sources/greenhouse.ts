import he from "he";
import { z } from "zod";
import { htmlToText } from "../text";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Greenhouse public Job Board API: one unauthenticated GET per board.
 * https://developers.greenhouse.io/job-board.html
 */
export const greenhouseBoardUrl = (boardToken: string) =>
  `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`;

const isoDate = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "not a date")
  .transform((s) => new Date(s));

/** Only the fields we use are required; everything else passes through into `raw`. */
export const GreenhouseJobSchema = z.looseObject({
  id: z.number().int(),
  title: z.string().trim().min(1),
  absolute_url: z.url(),
  updated_at: isoDate.nullish(),
  first_published: isoDate.nullish(),
  company_name: z.string().trim().min(1).nullish(),
  location: z.looseObject({ name: z.string().nullish() }).nullish(),
  content: z.string(),
});
export type GreenhouseJob = z.infer<typeof GreenhouseJobSchema>;

export const GreenhouseBoardSchema = z.looseObject({
  jobs: z.array(z.unknown()),
});

export class SourceFetchError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SourceFetchError";
  }
}

export type GreenhouseFetchResult = {
  postings: NormalizedPosting[];
  /** Jobs that failed validation; they are skipped, not stored. */
  invalid: { id: unknown; issues: string[] }[];
};

export async function fetchGreenhouseBoard(
  boardToken: string,
  opts: { fetchFn?: FetchFn; companyFallback?: string } = {},
): Promise<GreenhouseFetchResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = greenhouseBoardUrl(boardToken);
  const res = await fetchFn(url, {
    headers: { accept: "application/json", "user-agent": "outcome-agent (personal job search tool)" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new SourceFetchError(`Greenhouse board "${boardToken}" returned HTTP ${res.status}`, res.status);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new SourceFetchError(`Greenhouse board "${boardToken}" did not return JSON`);
  }
  return parseGreenhouseBoard(body, opts.companyFallback ?? boardToken);
}

export function parseGreenhouseBoard(body: unknown, companyFallback: string): GreenhouseFetchResult {
  const board = GreenhouseBoardSchema.safeParse(body);
  if (!board.success) {
    throw new SourceFetchError(`Greenhouse response has an unexpected shape: ${board.error.issues[0]?.message}`);
  }
  const result: GreenhouseFetchResult = { postings: [], invalid: [] };
  for (const item of board.data.jobs) {
    const job = GreenhouseJobSchema.safeParse(item);
    if (job.success) {
      result.postings.push(normalizeGreenhouseJob(job.data, companyFallback));
    } else {
      result.invalid.push({
        id: (item as { id?: unknown } | null)?.id,
        issues: job.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }
  }
  return result;
}

export function normalizeGreenhouseJob(job: GreenhouseJob, companyFallback: string): NormalizedPosting {
  // `content` is entity-escaped HTML: decode once to get HTML, then htmlToText decodes the text.
  const html = he.decode(job.content);
  return {
    externalId: String(job.id),
    url: job.absolute_url,
    title: job.title.replace(/\s+/g, " "),
    company: job.company_name ?? companyFallback,
    location: job.location?.name?.trim() || null,
    descriptionText: htmlToText(html),
    sourceUpdatedAt: job.updated_at ?? null,
    firstPublishedAt: job.first_published ?? null,
    raw: job,
  };
}
