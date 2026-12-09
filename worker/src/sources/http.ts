import type { z } from "zod";
import type { FetchFn, NormalizedPosting } from "./types";

export const USER_AGENT = "outcome-agent (personal job search tool)";

export class SourceFetchError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SourceFetchError";
  }
}

/** One polite GET: identifies itself, times out after 30 s, and fails with a clear message. */
export async function fetchBody(
  url: string,
  label: string,
  opts: { fetchFn?: FetchFn; accept?: string } = {},
): Promise<Response> {
  const fetchFn = opts.fetchFn ?? fetch;
  const res = await fetchFn(url, {
    headers: { accept: opts.accept ?? "application/json", "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new SourceFetchError(`${label} returned HTTP ${res.status}`, res.status);
  return res;
}

export async function fetchJson(url: string, label: string, opts: { fetchFn?: FetchFn } = {}): Promise<unknown> {
  const res = await fetchBody(url, label, opts);
  try {
    return await res.json();
  } catch {
    throw new SourceFetchError(`${label} did not return JSON`);
  }
}

export type SourceResult = {
  postings: NormalizedPosting[];
  /** Items that failed validation; they are skipped, not stored. */
  invalid: { id: unknown; issues: string[] }[];
};

/** Validates each item on its own, so one malformed job doesn't sink the whole board. */
export function normalizeEach<T>(
  items: unknown[],
  schema: z.ZodType<T>,
  normalize: (item: T) => NormalizedPosting | null,
): SourceResult {
  const result: SourceResult = { postings: [], invalid: [] };
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (!parsed.success) {
      result.invalid.push({
        id: (item as { id?: unknown } | null)?.id,
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
      continue;
    }
    const posting = normalize(parsed.data);
    if (posting) result.postings.push(posting);
  }
  return result;
}

export const isoDate = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Facts the API gives as fields, written as plain lines so the ranker can read and quote them. */
export function factLines(lines: (string | null | undefined | false)[]): string {
  return lines.filter(Boolean).join("\n");
}
