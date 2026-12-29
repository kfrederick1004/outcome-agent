import type { Matcher, Verdict } from "../src/match/types";
import { VERDICTS } from "../src/match/types";
import { SAMPLE_JOBS } from "../src/samples/jobs";
import { SAMPLE_PROFILES } from "../src/samples/profiles";
import type { EvalCase } from "./cases";

export type EvalRow = EvalCase & { got: Verdict; score: number; pass: boolean };
export type EvalReport = {
  engine: string;
  rows: EvalRow[];
  accuracy: number;
  /** confusion[expected][got] */
  confusion: Record<Verdict, Record<Verdict, number>>;
  /** Strong matches graded "none": the costliest miss, a job you'd never see. */
  missedStrong: number;
};

export async function runEval(matcher: Matcher, cases: EvalCase[]): Promise<EvalReport> {
  const rows: EvalRow[] = [];
  for (const c of cases) {
    const job = SAMPLE_JOBS.find((j) => j.id === c.jobId);
    if (!job) throw new Error(`No sample job ${c.jobId}`);
    const r = await matcher.match(SAMPLE_PROFILES[c.profileId], job);
    rows.push({ ...c, got: r.verdict, score: r.score, pass: r.verdict === c.expected });
  }
  const confusion = Object.fromEntries(VERDICTS.map((e) => [e, Object.fromEntries(VERDICTS.map((g) => [g, 0]))])) as EvalReport["confusion"];
  for (const r of rows) confusion[r.expected][r.got]++;
  return {
    engine: matcher.engine,
    rows,
    accuracy: rows.filter((r) => r.pass).length / rows.length,
    confusion,
    missedStrong: rows.filter((r) => r.expected === "strong" && r.got === "none").length,
  };
}

export function formatReport(r: EvalReport): string {
  const lines = [
    `Engine: ${r.engine}`,
    `Accuracy: ${(r.accuracy * 100).toFixed(1)}% (${r.rows.filter((x) => x.pass).length}/${r.rows.length})`,
    `Strong matches missed entirely: ${r.missedStrong}`,
    "",
    "expected \\ got   strong  partial  none",
    ...VERDICTS.map((e) => `${e.padEnd(16)} ${VERDICTS.map((g) => String(r.confusion[e][g]).padStart(6)).join("   ")}`),
  ];
  const fails = r.rows.filter((x) => !x.pass);
  if (fails.length) lines.push("", "Misses:", ...fails.map((f) => `  ${f.profileId}/${f.jobId}: expected ${f.expected}, got ${f.got} (${f.score})`));
  return lines.join("\n");
}
