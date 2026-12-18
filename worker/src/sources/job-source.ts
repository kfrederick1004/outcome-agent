import type { sources } from "@outcome/db";
import { JobPostingSchema, parseSalary, type FetchFn, type JobPosting, type JobSource } from "@outcome/core";
import { fetchSource } from "./index";
import type { NormalizedPosting } from "./types";

type SourceRow = typeof sources.$inferSelect;

const LABEL: Record<SourceRow["type"], string> = {
  greenhouse: "Greenhouse",
  ashby: "Ashby",
  lever: "Lever",
  hn_whos_hiring: "HN Who's Hiring",
  remotive: "Remotive",
  remoteok: "Remote OK",
  jobicy: "Jobicy",
  himalayas: "Himalayas",
};

/** A worker posting in the portable JobPosting shape the matchers and the demo use. */
export function toJobPosting(p: NormalizedPosting, sourceType: SourceRow["type"]): JobPosting {
  const text = p.descriptionText;
  const remote = /\bremote\b/i.test(`${p.location ?? ""} ${text.slice(0, 600)}`);
  const contract = /\b(contract|contractor|freelance|per hour|hourly)\b/i.test(`${p.title} ${text}`);
  return JobPostingSchema.parse({
    id: `${sourceType}-${p.externalId}`,
    title: p.title,
    company: p.company,
    location: p.location,
    remote,
    employmentType: contract ? "contract" : "unknown",
    salary: parseSalary(text),
    url: p.url,
    description: text || p.title,
    contact: null,
    source: LABEL[sourceType],
    postedAt: (p.firstPublishedAt ?? p.sourceUpdatedAt)?.toISOString() ?? null,
  });
}

/**
 * Any configured job board (a row from sources.yaml) as a JobSource. This is the daily worker's
 * existing ingestion, unchanged, behind the same interface as the demo's sample and pasted jobs.
 */
export class BoardJobSource implements JobSource {
  readonly id: string;
  readonly label: string;
  constructor(
    private readonly row: SourceRow,
    private readonly fetchFn?: FetchFn,
  ) {
    this.id = `${row.type}/${row.name}`;
    this.label = `${LABEL[row.type]}: ${row.name}`;
  }
  async fetchJobs(): Promise<JobPosting[]> {
    const result = await fetchSource(this.row, this.fetchFn);
    return result.postings.map((p) => toJobPosting(p, this.row.type));
  }
}
