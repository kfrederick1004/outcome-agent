import { discoveryChecks, sources, type Db, type SourceType } from "@outcome/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { forEachConcurrent } from "../concurrency";
import { fetchSource } from "../sources";
import { fetchJson, SourceFetchError, USER_AGENT } from "../sources/http";
import type { FetchFn } from "../sources/types";
import { robotsAllows } from "./robots";

/**
 * YC discovery: finds the public job boards (Ashby, Greenhouse, Lever) of hiring YC startups and
 * adds them as sources, so their postings flow through ranking and the digest like any other.
 *
 * The company list is the community-maintained JSON mirror of YC's directory
 * (https://github.com/yc-oss/api), which has no postings, only companies. A board counts as the
 * company's only with proof: its own website links to the board, or the board's postings mention
 * the company's website. A matching name alone is not enough ("Ditto" and "Atlas" on Ashby are
 * different companies from the YC ones).
 */
export const YC_HIRING_URL = "https://yc-oss.github.io/api/companies/hiring.json";

const YcCompanySchema = z.looseObject({
  slug: z.string().min(1),
  name: z.string().min(1),
  website: z.string().nullish(),
  team_size: z.number().nullish(),
  status: z.string().nullish(),
  isHiring: z.boolean().nullish(),
  batch: z.string().nullish(),
});
export type YcCompany = z.infer<typeof YcCompanySchema>;

export type DiscoveryConfig = {
  minTeamSize: number;
  maxTeamSize: number;
  /** Companies checked per run. The first pass over the list spreads across a few days. */
  maxPerRun: number;
  /** Days before a company with no board found is checked again. */
  recheckDays: number;
  concurrency: number;
};
export const DEFAULT_DISCOVERY: DiscoveryConfig = { minTeamSize: 11, maxTeamSize: 500, maxPerRun: 150, recheckDays: 30, concurrency: 4 };

const EnvSchema = z.object({
  YC_DISCOVERY: z.enum(["on", "off"]).default("on"),
  YC_TEAM_SIZE: z
    .string()
    .regex(/^\d+-\d+$/, 'use "min-max", such as 11-500')
    .default(`${DEFAULT_DISCOVERY.minTeamSize}-${DEFAULT_DISCOVERY.maxTeamSize}`),
  YC_DISCOVERY_MAX_PER_RUN: z.coerce.number().int().min(1).max(1000).default(DEFAULT_DISCOVERY.maxPerRun),
});

export function readDiscoveryConfig(env: NodeJS.ProcessEnv = process.env): DiscoveryConfig | null {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  const e = EnvSchema.parse(cleaned);
  if (e.YC_DISCOVERY === "off") return null;
  const [min, max] = e.YC_TEAM_SIZE.split("-").map(Number) as [number, number];
  if (min > max) throw new Error(`YC_TEAM_SIZE: ${min} is more than ${max}`);
  return { ...DEFAULT_DISCOVERY, minTeamSize: min, maxTeamSize: max, maxPerRun: e.YC_DISCOVERY_MAX_PER_RUN };
}

/** Validates each company on its own; malformed entries are counted and skipped. */
export function parseYcList(body: unknown): { companies: YcCompany[]; invalid: number } {
  if (!Array.isArray(body)) throw new SourceFetchError("YC company list is not an array");
  const companies: YcCompany[] = [];
  let invalid = 0;
  for (const item of body) {
    const parsed = YcCompanySchema.safeParse(item);
    if (parsed.success) companies.push(parsed.data);
    else invalid++;
  }
  return { companies, invalid };
}

export function ycCandidates(companies: YcCompany[], cfg: Pick<DiscoveryConfig, "minTeamSize" | "maxTeamSize">): YcCompany[] {
  return companies.filter(
    (c) =>
      (c.status ?? "Active") === "Active" &&
      c.isHiring !== false &&
      c.team_size != null &&
      c.team_size >= cfg.minTeamSize &&
      c.team_size <= cfg.maxTeamSize &&
      !!websiteHost(c.website),
  );
}

export type BoardType = Extract<SourceType, "ashby" | "greenhouse" | "lever">;
export type Board = { type: BoardType; slug: string };

const NOT_A_BOARD = new Set(["embed", "api", "v1", "js", "job_board", "jobs", "careers", "posting-api"]);
const BOARD_LINKS: [BoardType, RegExp][] = [
  ["ashby", /\bjobs\.ashbyhq\.com\/([A-Za-z0-9._-]+)/g],
  ["ashby", /\bapi\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9._-]+)/g],
  ["greenhouse", /\b(?:job-)?boards\.greenhouse\.io\/(?!embed\b)([A-Za-z0-9._-]+)/g],
  ["greenhouse", /\bboards\.greenhouse\.io\/embed\/job_board(?:\/js)?\?for=([A-Za-z0-9._-]+)/g],
  ["greenhouse", /\bboards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9._-]+)/g],
  ["lever", /\bjobs\.lever\.co\/([A-Za-z0-9._-]+)/g],
];

/** Job-board links in a page, such as jobs.ashbyhq.com/acme or boards.greenhouse.io/embed/job_board?for=acme. */
export function boardLinks(html: string): Board[] {
  const seen = new Map<string, Board>();
  for (const [type, re] of BOARD_LINKS) {
    for (const m of html.matchAll(re)) {
      const slug = m[1]!.replace(/\.+$/, "").toLowerCase();
      if (!slug || NOT_A_BOARD.has(slug)) continue;
      seen.set(`${type}:${slug}`, { type, slug });
    }
  }
  return [...seen.values()];
}

export function websiteHost(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    return url.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

type Deps = { fetchFn: FetchFn; robots: Map<string, Promise<string>> };

const PAGE_TIMEOUT_MS = 10_000;
const MAX_PAGE_CHARS = 2_000_000;

/** One page of the company's site, if robots.txt allows it; "" when it can't be read. */
async function readPage(url: URL, deps: Deps): Promise<string> {
  let robots = deps.robots.get(url.origin);
  if (!robots) {
    robots = getText(new URL("/robots.txt", url.origin), deps.fetchFn);
    deps.robots.set(url.origin, robots);
  }
  if (!robotsAllows(await robots, url.pathname)) return "";
  return getText(url, deps.fetchFn);
}

async function getText(url: URL, fetchFn: FetchFn): Promise<string> {
  try {
    const res = await fetchFn(url.toString(), {
      headers: { accept: "text/html,text/plain;q=0.9,*/*;q=0.5", "user-agent": USER_AGENT },
      redirect: "follow",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return "";
    return (await res.text()).slice(0, MAX_PAGE_CHARS);
  } catch {
    return "";
  }
}

/** Boards linked from the company's homepage, /careers or /jobs (stops at the first page with links). */
async function boardsOnWebsite(c: YcCompany, deps: Deps): Promise<Board[]> {
  const host = websiteHost(c.website)!;
  for (const path of ["/", "/careers", "/jobs"]) {
    const found = boardLinks(await readPage(new URL(path, `https://${host}`), deps));
    if (found.length) return found;
  }
  return [];
}

/** The board's postings, or null if the board doesn't exist. Other failures throw. */
async function openBoard(board: Board, company: string, fetchFn: FetchFn) {
  const key = { ashby: "board", greenhouse: "boardToken", lever: "site" }[board.type];
  const row = {
    id: 0,
    type: board.type,
    name: board.slug,
    config: { [key]: board.slug, company },
    enabled: true,
    origin: "yc" as const,
    lastFetchedAt: null,
    createdAt: new Date(),
  };
  try {
    return (await fetchSource(row, fetchFn)).postings;
  } catch (err) {
    if (err instanceof SourceFetchError && (err.status === 404 || err.status === 400)) return null;
    // Lever answers a missing site with 200 and {ok: false}; treat any shape error as "no board".
    if (err instanceof SourceFetchError && err.status === undefined) return null;
    throw err;
  }
}

export type CompanyCheck =
  | { outcome: "found"; board: Board; via: "website" | "name"; postings: number }
  | { outcome: "none"; detail: string };

/** Looks for one company's job board. Exported for tests. */
export async function checkCompany(c: YcCompany, deps: Deps): Promise<CompanyCheck> {
  // 1. Boards the company links from its own site are its own.
  let best: { board: Board; postings: number } | null = null;
  for (const board of (await boardsOnWebsite(c, deps)).slice(0, 3)) {
    const postings = await openBoard(board, c.name, deps.fetchFn);
    if (postings && (!best || postings.length > best.postings)) best = { board, postings: postings.length };
  }
  if (best) return { outcome: "found", via: "website", ...best };

  // 2. Guess the board name; keep it only if its postings mention the company's website.
  const host = websiteHost(c.website)!;
  const guesses = [...new Set([c.slug.toLowerCase(), c.name.toLowerCase().replace(/[^a-z0-9]/g, "")])].filter(Boolean);
  for (const slug of guesses) {
    for (const type of ["ashby", "greenhouse", "lever"] as const) {
      const postings = await openBoard({ type, slug }, c.name, deps.fetchFn);
      if (!postings?.length) continue;
      const mentionsSite = postings.some((p) => `${p.descriptionText} ${p.url}`.toLowerCase().includes(host));
      if (mentionsSite) return { outcome: "found", via: "name", board: { type, slug }, postings: postings.length };
    }
  }
  return { outcome: "none", detail: "no job board linked from its site or matching its name" };
}

export type DiscoveryStats = {
  listed: number;
  invalid: number;
  candidates: number;
  checked: number;
  found: number;
  /** Company names of sources added this run. */
  added: string[];
  none: number;
  errors: { company: string; error: string }[];
  /** Candidates still waiting for a first check, after this run. */
  backlog: number;
};

/**
 * Checks up to `maxPerRun` YC companies that are due (never checked; or no board found more than
 * `recheckDays` ago; or an error more than a day ago) and adds the boards it finds as enabled sources.
 * Companies already found are not checked again. An existing source for the same board is left as
 * it is, so a board you turned off in sources.yaml stays off.
 */
export async function discoverYc(
  db: Db,
  opts: { config: DiscoveryConfig; fetchFn?: FetchFn; now?: Date; log?: (line: string) => void },
): Promise<DiscoveryStats> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? new Date();
  const log = opts.log ?? (() => {});
  const { companies, invalid } = parseYcList(await fetchJson(YC_HIRING_URL, "YC company list", { fetchFn }));
  const candidates = ycCandidates(companies, opts.config);

  const checks = new Map(
    (await db.select().from(discoveryChecks).where(eq(discoveryChecks.origin, "yc"))).map((c) => [c.key, c]),
  );
  const day = 24 * 60 * 60 * 1000;
  const isDue = (c: YcCompany) => {
    const prior = checks.get(c.slug);
    if (!prior) return true;
    if (prior.outcome === "found") return false;
    const wait = prior.outcome === "error" ? day : opts.config.recheckDays * day;
    return now.getTime() - prior.checkedAt.getTime() >= wait;
  };
  // Never-checked companies first, then the longest-waiting rechecks.
  const due = candidates
    .filter(isDue)
    .sort((a, b) => (checks.get(a.slug)?.checkedAt.getTime() ?? 0) - (checks.get(b.slug)?.checkedAt.getTime() ?? 0))
    .slice(0, opts.config.maxPerRun);

  const stats: DiscoveryStats = {
    listed: companies.length,
    invalid,
    candidates: candidates.length,
    checked: 0,
    found: 0,
    added: [],
    none: 0,
    errors: [],
    backlog: 0,
  };
  if (due.length) log(`YC discovery: checking ${due.length} of ${candidates.length} hiring YC companies (${opts.config.minTeamSize}-${opts.config.maxTeamSize} people)`);

  const deps: Deps = { fetchFn, robots: new Map() };
  await forEachConcurrent(due, opts.config.concurrency, async (c) => {
    let result: CompanyCheck | { outcome: "error"; detail: string };
    try {
      result = await checkCompany(c, deps);
    } catch (err) {
      result = { outcome: "error", detail: (err as Error).message };
    }
    stats.checked++;
    let sourceId: number | null = null;
    if (result.outcome === "found") {
      stats.found++;
      const { id, added } = await addBoard(db, result.board, c);
      sourceId = id;
      if (added) stats.added.push(c.name);
    } else if (result.outcome === "none") {
      stats.none++;
    } else {
      stats.errors.push({ company: c.name, error: result.detail });
    }
    const detail =
      result.outcome === "found" ? `${result.board.type}:${result.board.slug} via ${result.via}, ${result.postings} postings` : result.detail;
    const values = { origin: "yc" as const, key: c.slug, company: c.name, outcome: result.outcome, sourceId, detail, checkedAt: now };
    await db
      .insert(discoveryChecks)
      .values(values)
      .onConflictDoUpdate({ target: [discoveryChecks.origin, discoveryChecks.key], set: { ...values } });
  });

  const checkedNow = new Set(due.map((c) => c.slug));
  stats.backlog = candidates.filter((c) => !checks.has(c.slug) && !checkedNow.has(c.slug)).length;
  return stats;
}

/** Adds the board as an enabled source, unless a source for it already exists. */
async function addBoard(db: Db, board: Board, c: YcCompany): Promise<{ id: number; added: boolean }> {
  const key = { ashby: "board", greenhouse: "boardToken", lever: "site" }[board.type];
  const [existing] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(
      and(
        eq(sources.type, board.type),
        sql`(${sources.name} = ${board.slug} or lower(${sources.config}->>${key}) = ${board.slug})`,
      ),
    );
  if (existing) return { id: existing.id, added: false };
  const size = `~${c.team_size} people${c.batch ? `, YC ${c.batch}` : ""}`;
  const [row] = await db
    .insert(sources)
    .values({ type: board.type, name: board.slug, config: { [key]: board.slug, company: c.name, size }, enabled: true, origin: "yc" })
    .onConflictDoNothing()
    .returning({ id: sources.id });
  if (row) return { id: row.id, added: true };
  // Another check added it a moment ago.
  const [again] = await db.select({ id: sources.id }).from(sources).where(and(eq(sources.type, board.type), eq(sources.name, board.slug)));
  return { id: again!.id, added: false };
}
