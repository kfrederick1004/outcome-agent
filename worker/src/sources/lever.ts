import { z } from "zod";
import { htmlToText } from "../text";
import { factLines, fetchJson, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Lever public Postings API: one unauthenticated GET per site.
 * https://github.com/lever/postings-api
 * `site` is the name in the company's jobs URL: jobs.lever.co/<site>.
 */
export const leverSiteUrl = (site: string) => `https://api.lever.co/v0/postings/${encodeURIComponent(site)}?mode=json`;

export const LeverPostingSchema = z.looseObject({
  id: z.string().min(1),
  text: z.string().trim().min(1),
  hostedUrl: z.url(),
  applyUrl: z.url().nullish(),
  createdAt: z.number().nullish(),
  categories: z
    .looseObject({
      location: z.string().nullish(),
      allLocations: z.array(z.string()).nullish(),
      commitment: z.string().nullish(),
      team: z.string().nullish(),
    })
    .nullish(),
  workplaceType: z.string().nullish(),
  description: z.string().nullish(),
  lists: z.array(z.looseObject({ text: z.string(), content: z.string() })).nullish(),
  additional: z.string().nullish(),
  salaryRange: z
    .looseObject({ min: z.number(), max: z.number(), currency: z.string(), interval: z.string().nullish() })
    .nullish(),
});
export type LeverPosting = z.infer<typeof LeverPostingSchema>;

export async function fetchLeverSite(site: string, opts: { fetchFn?: FetchFn; company: string }): Promise<SourceResult> {
  const body = await fetchJson(leverSiteUrl(site), `Lever site "${site}"`, opts);
  return parseLeverSite(body, opts.company);
}

export function parseLeverSite(body: unknown, company: string): SourceResult {
  if (!Array.isArray(body)) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new SourceFetchError(`Lever response has an unexpected shape${message ? `: ${String(message)}` : ""}`);
  }
  return normalizeEach(body, LeverPostingSchema, (p) => normalizeLeverPosting(p, company));
}

function formatSalary(s: NonNullable<LeverPosting["salaryRange"]>): string {
  const symbol = s.currency === "USD" ? "$" : `${s.currency} `;
  const money = (n: number) => `${symbol}${n.toLocaleString("en-US")}`;
  const per = s.interval?.includes("hour") ? " per hour" : s.interval?.includes("year") ? " per year" : "";
  return `${money(s.min)} - ${money(s.max)}${per}`;
}

export function normalizeLeverPosting(p: LeverPosting, company: string): NormalizedPosting {
  const html = [
    p.description ?? "",
    ...(p.lists ?? []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`),
    p.additional ?? "",
  ].join("\n");
  const places = p.categories?.allLocations?.length ? p.categories.allLocations : [p.categories?.location];
  const workplace = p.workplaceType === "remote" ? "Remote" : p.workplaceType === "hybrid" ? "Hybrid" : null;
  const location = [workplace, ...places.map((l) => l?.trim()).filter(Boolean)].filter(Boolean).join(" | ");
  const commitment = p.categories?.commitment;
  const facts = factLines([
    commitment && `Employment type: ${/contract|freelance/i.test(commitment) ? `Contract role (${commitment})` : commitment}`,
    p.salaryRange && `Salary: ${formatSalary(p.salaryRange)}`,
  ]);
  const created = p.createdAt ? new Date(p.createdAt) : null;
  return {
    externalId: p.id,
    url: p.hostedUrl,
    applyUrl: p.applyUrl ?? null,
    title: p.text.replace(/\s+/g, " "),
    company,
    location: location || null,
    descriptionText: [htmlToText(html), facts].filter(Boolean).join("\n"),
    sourceUpdatedAt: created,
    firstPublishedAt: created,
    raw: p,
  };
}
