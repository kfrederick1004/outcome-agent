import { renderDigest, type DigestEmail } from "../digest";
import type { JobPosting } from "../jobs/types";
import type { MatchResult } from "../match/types";

const TYPE: Record<JobPosting["employmentType"], string | null> = { full_time: "full time", contract: "contract", part_time: "part time", unknown: null };

/** The morning email for jobs approved in the demo, rendered by the same function the worker sends with. */
export function demoDigest(items: { job: JobPosting; match: MatchResult }[], appUrl: string): DigestEmail {
  const sorted = [...items].sort((a, b) => b.match.score - a.match.score);
  return renderDigest({
    appUrl,
    total: sorted.length,
    threshold: Math.min(...sorted.map((i) => i.match.score), 100),
    maxAgeHours: 24,
    items: sorted.map(({ job, match }) => ({
      score: match.score,
      title: job.title,
      company: job.company,
      url: job.url ?? `${appUrl}/demo/tracker#${job.id}`,
      meta: [job.company, job.location, TYPE[job.employmentType], `via ${job.source}`].filter(Boolean).join(" · "),
      summary: match.summary,
      strengths: match.met.map((m) => ({ claim: m.evidence, quote: m.requirement })),
      gaps: match.missing.map((m) => ({ claim: m.note ?? "No evidence in your profile for", quote: m.requirement })),
    })),
  });
}
