import he from "he";
import { z } from "zod";
import { htmlToText } from "../text";
import { fetchJson, isoDate, normalizeEach, SourceFetchError, type SourceResult } from "./http";
import type { FetchFn, NormalizedPosting } from "./types";

/**
 * Hacker News "Ask HN: Who is hiring?", the monthly thread posted by the whoishiring account.
 * Read through Algolia's public HN API: one search for the newest thread, one request for the
 * whole comment tree. https://hn.algolia.com/api
 */
export const HN_SEARCH_URL =
  "https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=10";
export const hnItemUrl = (id: string | number) => `https://hn.algolia.com/api/v1/items/${id}`;

const SearchSchema = z.looseObject({
  hits: z.array(z.looseObject({ objectID: z.string(), title: z.string().nullish(), created_at: z.string() })),
});

const CommentSchema = z.looseObject({
  id: z.number(),
  author: z.string().nullish(),
  text: z.string().nullish(),
  created_at: z.string(),
});
type HnComment = z.infer<typeof CommentSchema>;

const ThreadSchema = z.looseObject({ id: z.number(), title: z.string().nullish(), children: z.array(z.unknown()) });

/** The newest "Who is hiring?" thread (not "Who wants to be hired?" or "Freelancer?"). */
export function latestHiringThread(search: unknown): { id: string; title: string } {
  const parsed = SearchSchema.safeParse(search);
  if (!parsed.success) throw new SourceFetchError("HN search response has an unexpected shape");
  const hit = parsed.data.hits
    .filter((h) => /^Ask HN: Who is hiring\?/i.test(h.title ?? ""))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!hit) throw new SourceFetchError('No "Who is hiring?" thread found');
  return { id: hit.objectID, title: hit.title! };
}

export async function fetchHnWhosHiring(opts: { fetchFn?: FetchFn } = {}): Promise<SourceResult & { thread: string }> {
  const thread = latestHiringThread(await fetchJson(HN_SEARCH_URL, "HN search", opts));
  const tree = await fetchJson(hnItemUrl(thread.id), `HN thread ${thread.id}`, opts);
  return { ...parseHnThread(tree), thread: thread.title };
}

export function parseHnThread(body: unknown): SourceResult {
  const thread = ThreadSchema.safeParse(body);
  if (!thread.success) throw new SourceFetchError(`HN thread has an unexpected shape: ${thread.error.issues[0]?.message}`);
  // Only top-level comments are postings; replies are questions and answers.
  return normalizeEach(thread.data.children, CommentSchema, normalizeHnComment);
}

const ROLE =
  /\b(engineer|engineering|developer|dev|programmer|architect|designer|scientist|researcher|analyst|manager|lead|director|head of|sre|devops|founding|full[- ]?stack|back[- ]?end|front[- ]?end|ml|ai|intern|cto|vp|product|marketing|sales|recruiter|operations|support|roles?|positions?)\b/i;
const NOT_PLACE =
  /[$€£]|https?:|www\.|\.(com|ai|io|co|dev)\b|\b(full[- ]?time|part[- ]?time|contract|freelance|intern(ship)?s?|equity|salary|series [a-e]|seed|funded|visa|yc ?[ws]?'?\d\d)\b/i;
const WORK_MODE = /\b(remote|onsite|on-site|hybrid|in[- ]office)\b/i;
/** Case matters here: "US" and "NYC" are places, "us" is not. */
const PLACE_CODE = /,\s*[A-Z]{2}\b|\b(US|USA|UK|EU|NYC|SF|LA)\b/;
const PLACE_HINT = { test: (s: string) => WORK_MODE.test(s) || PLACE_CODE.test(s) };
/** "Berlin", "New York City", "San Francisco Bay Area": capitalised words, nothing else. */
const PLACE_NAME = /^[A-Z][a-z]+(?:[ -][A-Z][a-z]+){0,3}$/;
/** "Austin, TX" or "London, United Kingdom": a comma followed by a capitalised place, not a sentence. */
const PLACE_LIST = /^[A-Z][\w.' -]*,\s*[A-Z]/;
/** A role named in the opening text, for headers that don't name one. Case-sensitive on purpose. */
const ROLE_IN_TEXT =
  /\b(?:(?:[Ss]enior|[Ss]taff|[Ll]ead|[Pp]rincipal|[Ff]ounding|[Jj]unior|[Ss]r\.?)\s+)?(?:(?!(?:Our|The|We|Your|Many|All|Some)\b)[A-Z][\w/+.-]*\s+){1,3}(?:[Ee]ngineer|[Dd]eveloper|[Aa]rchitect|[Dd]esigner|[Ss]cientist)s?\b/;
export const NO_TITLE = "Open roles (see posting)";

/** "Shepherd (Series B) | Senior SRE | NYC/SF ONSITE | Full-time" → company, title, location. */
export function parseHeader(header: string): { company: string; title: string; location: string | null } {
  const cleaned = header.replace(/^[*_\s]+|[*_\s]+$/g, "");
  // Most headers use pipes; some use dashes ("Tether – Senior Node.js Engineer – Remote").
  const parts = (cleaned.includes("|") ? cleaned.split("|") : cleaned.split(/\s[–—-]\s/))
    .map((p) => p.trim())
    .filter(Boolean);
  let company = (parts[0] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  // "Thinkwell Is Hiring: AI Engineers…" → "Thinkwell"
  company = company.split(/\s+is hiring\b|:\s/i)[0]!.trim() || "Unknown company";
  const rest = parts.slice(1);
  const title = rest.find((p) => ROLE.test(p) && !PLACE_HINT.test(p) && !NOT_PLACE.test(p) && p.length <= 120) ?? NO_TITLE;
  const places = rest.filter(
    (p) => {
      if (p === title || NOT_PLACE.test(p)) return false;
      const bare = p.replace(/\s*\([^)]*\)/g, ""); // "San Francisco (U.S. Person Required)"
      return PLACE_HINT.test(p) || PLACE_LIST.test(bare) || PLACE_NAME.test(bare);
    },
  );
  return { company, title, location: places.length ? places.join(" | ") : null };
}

export function normalizeHnComment(c: HnComment): NormalizedPosting | null {
  if (!c.text?.trim()) return null; // deleted or dead
  const firstParagraph = c.text.split(/<p>/i)[0]!;
  const header = he.decode(firstParagraph.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const { company, location, ...header_ } = parseHeader(header);
  const descriptionText = htmlToText(c.text.replace(/<p>/gi, "\n<p>"));
  let title = header_.title;
  if (title === NO_TITLE) {
    const found = descriptionText.slice(0, 600).match(ROLE_IN_TEXT)?.[0];
    if (found) title = found.replace(/\s+/g, " ").trim();
  }
  const posted = isoDate(c.created_at);
  return {
    externalId: String(c.id),
    url: `https://news.ycombinator.com/item?id=${c.id}`,
    title,
    company,
    location,
    descriptionText,
    sourceUpdatedAt: posted,
    firstPublishedAt: posted,
    raw: c,
  };
}
