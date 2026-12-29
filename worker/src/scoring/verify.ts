import type { RejectedReason, ScoreReason } from "@outcome/db";
import { normalizeForMatch } from "../text";
import type { FitScoreInput } from "./schema";

/**
 * Checks each reason's citations: the quote must appear in the posting text and every
 * fact key must exist. Reasons that fail are returned separately so they are never shown
 * as fact. A strength must cite at least one fact; a gap may cite none.
 */
export function verifyCitations(
  input: FitScoreInput,
  postingText: string,
  factKeys: ReadonlySet<string>,
): { reasons: ScoreReason[]; rejected: RejectedReason[] } {
  const haystack = normalizeForMatch(postingText);
  const reasons: ScoreReason[] = [];
  const rejected: RejectedReason[] = [];

  for (const r of input.reasons) {
    const reason: ScoreReason = {
      polarity: r.polarity,
      dimension: r.dimension,
      claim: r.claim,
      postingQuote: r.posting_quote,
      factKeys: r.fact_keys,
    };
    const problems: string[] = [];
    if (!haystack.includes(normalizeForMatch(stripEllipsis(r.posting_quote)))) {
      problems.push("posting_quote not found in posting");
    }
    const unknown = r.fact_keys.filter((k) => !factKeys.has(k));
    if (unknown.length) problems.push(`unknown fact keys: ${unknown.join(", ")}`);
    if (r.polarity === "strength" && r.fact_keys.length === 0) problems.push("strength cites no profile fact");

    if (problems.length) rejected.push({ ...reason, problems });
    else reasons.push(reason);
  }
  return { reasons, rejected };
}

/** Quotes sometimes come back wrapped in quotation marks or trailing "..."; neither is part of the posting. */
function stripEllipsis(quote: string): string {
  return quote
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, "")
    .replace(/^(?:\.\.\.|…)\s*|\s*(?:\.\.\.|…)$/g, "");
}
