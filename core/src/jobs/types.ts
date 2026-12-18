import { z } from "zod";

export const JobPostingSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  company: z.string().trim().min(1),
  /** As the posting states it: "Remote (US)", "Denver, CO (hybrid)". */
  location: z.string().trim().min(1).nullable(),
  remote: z.boolean(),
  employmentType: z.enum(["full_time", "contract", "part_time", "unknown"]),
  salary: z
    .strictObject({ min: z.number().positive(), max: z.number().positive(), period: z.enum(["year", "hour"]) })
    .nullable(),
  url: z.string().min(1).nullable(),
  /** Plain text. Sections ("Requirements", "Nice to have") are lines of their own; list items start with "- ". */
  description: z.string().trim().min(1),
  /** Who the posting names as the hiring contact, if anyone. Never looked up elsewhere. */
  contact: z.strictObject({ name: z.string().min(1), title: z.string().min(1) }).nullable(),
  /** Where the posting came from, for the "via …" credit: "Sample jobs", "Greenhouse", "Pasted". */
  source: z.string().min(1),
  postedAt: z.string().nullable(),
});
export type JobPosting = z.infer<typeof JobPostingSchema>;

/** Anything that can supply postings: sample data, a pasted link, a job board, the worker's database. */
export interface JobSource {
  readonly id: string;
  readonly label: string;
  fetchJobs(): Promise<JobPosting[]>;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
