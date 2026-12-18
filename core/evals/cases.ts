import type { Verdict } from "../src/match/types";
import type { SampleProfileId } from "../src/samples/profiles";

/**
 * The eval set: every sample profile against every sample posting, with the verdict a careful
 * recruiter would give. "strong": apply now. "partial": real gaps or a logistics problem, worth a
 * look. "none": a different field, or a job they can't take (on-site elsewhere for a remote-only
 * contractor, say). Change an expectation only with a reason in the commit message.
 */
export const EXPECTED: Record<SampleProfileId, Record<string, Verdict>> = {
  "fullstack-engineer": {
    j01: "strong", // TypeScript, React, Node, Postgres, AWS: all there, remote, pays above the floor
    j02: "strong", // backend Node + Postgres + billing experience
    j03: "none", // Kubernetes/Terraform/Go platform role, 10+ years, on-site in San Francisco
    j04: "strong", // React/Next product engineer in Denver, hybrid
    j05: "partial", // React/TS fit, but a contract with design-systems and accessibility asks
    j06: "none", // ML research and PyTorch
    j07: "none", j08: "none", j09: "none", j10: "none", // design roles
    j11: "none", j12: "none", j13: "none", j14: "none", // data roles
    j15: "none", // sales
  },
  "product-designer": {
    j01: "none", j02: "none", j03: "none", j04: "none", j06: "none",
    j05: "none", // a frontend engineering contract, even though it mentions design systems
    j07: "strong", // Figma, research, design systems, accessibility, remote
    j08: "strong", // mobile UX in New York, hybrid
    j09: "none", // brand/print/motion, on-site Los Angeles, pays below the floor
    j10: "partial", // design systems fit, but asks 7+ years and team leadership
    j11: "none", j12: "none", j13: "none", j14: "none", j15: "none",
  },
  "freelance-contractor": {
    j01: "none", j02: "none", j03: "none", j04: "none", j05: "none", j06: "none",
    j07: "none", j08: "none", j09: "none", j10: "none",
    j11: "strong", // SQL, dbt, Snowflake, Looker contract, remote
    j12: "strong", // Python, Airflow, BigQuery freelance, remote
    j13: "none", // on-site Chicago, full time: a remote-only contractor can't take it
    j14: "partial", // Looker/SQL fit, but full time and below the hourly floor
    j15: "none",
  },
};

export type EvalCase = { profileId: SampleProfileId; jobId: string; expected: Verdict };

export const EVAL_CASES: EvalCase[] = Object.entries(EXPECTED).flatMap(([profileId, jobs]) =>
  Object.entries(jobs).map(([jobId, expected]) => ({ profileId: profileId as SampleProfileId, jobId, expected })),
);

/** Cases with recorded Claude responses in fixtures/claude/match/ (one strong, partial and none per profile). */
export const CLAUDE_FIXTURE_CASES: EvalCase[] = EVAL_CASES.filter((c) =>
  ["fullstack-engineer/j01", "fullstack-engineer/j05", "fullstack-engineer/j03", "product-designer/j07", "product-designer/j10", "product-designer/j09", "freelance-contractor/j11", "freelance-contractor/j14", "freelance-contractor/j13"].includes(
    `${c.profileId}/${c.jobId}`,
  ),
);
