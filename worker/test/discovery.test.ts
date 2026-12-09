import { ProfileFileSchema, SourcesFileSchema, digests, discoveryChecks, parseYamlFile, seed, sources, type Db } from "@outcome/db";
import { createTestDb } from "@outcome/db/testing";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newBoards, renderDigest } from "../src/digest";
import { robotsAllows } from "../src/discovery/robots";
import {
  DEFAULT_DISCOVERY,
  YC_HIRING_URL,
  boardLinks,
  checkCompany,
  discoverYc,
  parseYcList,
  readDiscoveryConfig,
  websiteHost,
  ycCandidates,
  type YcCompany,
} from "../src/discovery/yc";
import { runWorker } from "../src/run";
import { DEFAULT_SCORING_CONFIG } from "../src/scoring/score";
import { ashbyBoardUrl } from "../src/sources/ashby";
import { greenhouseBoardUrl } from "../src/sources/greenhouse";
import { leverSiteUrl } from "../src/sources/lever";
import type { FetchFn } from "../src/sources/types";
import { fakeEmbedder, fixturePath, greenhouseFixture, readFixture } from "./helpers";

/** Serves the given URLs (objects as JSON, strings as HTML, numbers as that status); everything else is a 404. */
function fakeWeb(routes: Record<string, unknown>): FetchFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    if (typeof body === "number") return new Response("error", { status: body });
    if (typeof body === "string") return new Response(body, { status: 200, headers: { "content-type": "text/html" } });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return Object.assign(fn, { calls });
}

const company = (slug: string, name: string, website: string, team_size = 40): YcCompany => ({
  slug,
  name,
  website,
  team_size,
  status: "Active",
  isHiring: true,
  batch: "W24",
});

const linear = company("linear", "Linear", "https://linear.app");
const anthropic = company("anthropic", "Anthropic", "https://www.anthropic.com");
const ditto = company("ditto", "Ditto", "http://dittowords.com", 14);
const fullscript = company("fullscript", "Fullscript", "https://fullscript.com");
const broken = company("broken", "Broken", "https://broken.dev");

/** The web as these five companies see it. */
const web = () => ({
  [YC_HIRING_URL]: [linear, anthropic, ditto, fullscript, broken],
  // Linear links its Ashby board from its homepage.
  "https://linear.app/": '<html><a href="https://jobs.ashbyhq.com/Linear/">Careers</a></html>',
  [ashbyBoardUrl("linear")]: readFixture("ashby/linear-jobs.json"),
  // Anthropic links nothing, but its Greenhouse board has its name and mentions anthropic.com.
  "https://anthropic.com/": "<html>no links</html>",
  [greenhouseBoardUrl("anthropic")]: greenhouseFixture(),
  // "ditto" on Ashby is another company: its postings never mention dittowords.com.
  "https://dittowords.com/": "<html></html>",
  [ashbyBoardUrl("ditto")]: readFixture("ashby/linear-jobs.json"),
  // Fullscript's site asks bots to stay out, so only the name guess can find its board.
  "https://fullscript.com/robots.txt": "User-agent: *\nDisallow: /",
  "https://fullscript.com/": '<a href="https://jobs.lever.co/should-not-be-read">x</a>',
  [leverSiteUrl("fullscript")]: readFixture("lever/postings.json"),
  // Broken's board is down.
  "https://broken.dev/": '<a href="https://jobs.lever.co/broken">Jobs</a>',
  [leverSiteUrl("broken")]: 503,
});

describe("robots.txt", () => {
  it("uses the * group, longest rule wins, Allow wins ties, and a missing file allows everything", () => {
    const txt = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/jobs\nDisallow: /*.pdf$";
    expect(robotsAllows(txt, "/")).toBe(true);
    expect(robotsAllows(txt, "/private/x")).toBe(false);
    expect(robotsAllows(txt, "/private/jobs/1")).toBe(true);
    expect(robotsAllows(txt, "/a/b.pdf")).toBe(false);
    expect(robotsAllows(txt, "/a/b.pdf?x")).toBe(true);
    expect(robotsAllows("", "/careers")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow:", "/careers")).toBe(true);
    expect(robotsAllows("User-agent: outcome-agent\nDisallow: /\n\nUser-agent: *\nAllow: /", "/x")).toBe(false);
  });
});

describe("YC discovery parts", () => {
  it("finds job-board links in every common form", () => {
    const html = `
      <a href="https://jobs.ashbyhq.com/Acme/123">x</a>
      <script src="https://boards.greenhouse.io/embed/job_board/js?for=betaco"></script>
      <a href="https://job-boards.greenhouse.io/gamma">x</a>
      <a href="https://jobs.lever.co/delta-inc">x</a>
      <a href="https://jobs.ashbyhq.com/embed">not a board</a>`;
    expect(boardLinks(html)).toEqual([
      { type: "ashby", slug: "acme" },
      { type: "greenhouse", slug: "gamma" },
      { type: "greenhouse", slug: "betaco" },
      { type: "lever", slug: "delta-inc" },
    ]);
  });

  it("reads a website's host", () => {
    expect(websiteHost("https://www.litellm.ai/")).toBe("litellm.ai");
    expect(websiteHost("dittowords.com")).toBe("dittowords.com");
    expect(websiteHost("")).toBeNull();
  });

  it("validates the YC list and keeps active, hiring companies of the right size", () => {
    const { companies, invalid } = parseYcList(readFixture("yc/hiring.json"));
    expect(invalid).toBe(1);
    expect(ycCandidates(companies, DEFAULT_DISCOVERY).map((c) => c.slug)).toEqual(["litellm", "ditto", "atlas"]);
    expect(() => parseYcList({ not: "a list" })).toThrow(/not an array/);
  });

  it("reads settings from .env: on by default, off when asked, and a team size range", () => {
    expect(readDiscoveryConfig({})).toEqual(DEFAULT_DISCOVERY);
    expect(readDiscoveryConfig({ YC_DISCOVERY: "off" })).toBeNull();
    expect(readDiscoveryConfig({ YC_TEAM_SIZE: "20-200", YC_DISCOVERY_MAX_PER_RUN: "50" })).toMatchObject({
      minTeamSize: 20,
      maxTeamSize: 200,
      maxPerRun: 50,
    });
    expect(() => readDiscoveryConfig({ YC_TEAM_SIZE: "500-11" })).toThrow(/more than/);
  });

  it("takes a board linked from the company's site, and a guessed one only with proof", async () => {
    const deps = () => ({ fetchFn: fakeWeb(web()), robots: new Map() });
    expect(await checkCompany(linear, deps())).toMatchObject({ outcome: "found", via: "website", board: { type: "ashby", slug: "linear" } });
    expect(await checkCompany(anthropic, deps())).toMatchObject({ outcome: "found", via: "name", board: { type: "greenhouse", slug: "anthropic" } });
    expect(await checkCompany(ditto, deps())).toMatchObject({ outcome: "none" });
  });

  it("doesn't read pages robots.txt disallows", async () => {
    const fetchFn = fakeWeb(web());
    expect(await checkCompany(fullscript, { fetchFn, robots: new Map() })).toMatchObject({ outcome: "found", via: "name" });
    expect(fetchFn.calls).toContain("https://fullscript.com/robots.txt");
    expect(fetchFn.calls).not.toContain("https://fullscript.com/");
    expect(fetchFn.calls.some((u) => u.includes("should-not-be-read"))).toBe(false);
  });
});

describe("discoverYc", () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    const path = fixturePath("../profile.example.yaml");
    const profile = parseYamlFile(path, readFileSync(path, "utf8"), ProfileFileSchema);
    // You turned Linear off in sources.yaml; discovery must leave it off.
    await seed(db, profile, SourcesFileSchema.parse({ sources: [{ type: "ashby", name: "linear", board: "linear", enabled: false }] }));
  });
  afterEach(() => close());

  it("adds found boards as enabled sources, records every check, and leaves your own sources alone", async () => {
    const stats = await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()) });
    expect(stats).toMatchObject({ listed: 5, candidates: 5, checked: 5, found: 3, none: 1, backlog: 0 });
    expect(stats.added.sort()).toEqual(["Anthropic", "Fullscript"]);
    expect(stats.errors).toEqual([{ company: "Broken", error: expect.stringMatching(/HTTP 503/) }]);

    const rows = await db.select().from(sources);
    expect(rows.find((s) => s.name === "linear")).toMatchObject({ enabled: false, origin: "config" });
    expect(rows.find((s) => s.name === "anthropic")).toMatchObject({
      type: "greenhouse",
      enabled: true,
      origin: "yc",
      config: { boardToken: "anthropic", company: "Anthropic", size: "~40 people, YC W24" },
    });
    const checks = await db.select().from(discoveryChecks);
    expect(checks.map((c) => [c.key, c.outcome]).sort()).toEqual([
      ["anthropic", "found"],
      ["broken", "error"],
      ["ditto", "none"],
      ["fullscript", "found"],
      ["linear", "found"],
    ]);
  });

  it("checks found companies once, retries errors after a day and misses after recheckDays", async () => {
    const day = 24 * 60 * 60 * 1000;
    const t0 = new Date("2026-12-09T12:00:00Z");
    await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()), now: t0 });

    const sameDay = await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()), now: new Date(t0.getTime() + 60_000) });
    expect(sameDay.checked).toBe(0);
    const nextDay = await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()), now: new Date(t0.getTime() + day) });
    expect(nextDay.checked).toBe(1); // Broken
    const nextMonth = await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()), now: new Date(t0.getTime() + 31 * day) });
    expect(nextMonth.checked).toBe(2); // Ditto and Broken again; found ones never
  });

  it("names new boards in the next sent digest only", async () => {
    await discoverYc(db, { config: DEFAULT_DISCOVERY, fetchFn: fakeWeb(web()) });
    expect((await newBoards(db)).sort()).toEqual(["Anthropic", "Fullscript"]);
    await db.insert(digests).values({ status: "failed", recipient: "me@example.com", subject: "x", threshold: 60 });
    expect(await newBoards(db)).toHaveLength(2);
    await db.insert(digests).values({ status: "sent", recipient: "me@example.com", subject: "x", threshold: 60 });
    expect(await newBoards(db)).toEqual([]);
  });

  it("checks at most maxPerRun companies and reports the rest as backlog", async () => {
    const stats = await discoverYc(db, { config: { ...DEFAULT_DISCOVERY, maxPerRun: 2 }, fetchFn: fakeWeb(web()) });
    expect(stats).toMatchObject({ checked: 2, backlog: 3 });
  });

  it("runs before ingest, so a found board's postings are ranked the same run, and the digest names it", async () => {
    const result = await runWorker({
      db,
      fetchFn: fakeWeb(web()),
      embedder: fakeEmbedder(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 1,
      maxToScore: 0,
      discovery: DEFAULT_DISCOVERY,
    });
    expect(result.stats.sources.anthropic).toMatchObject({ new: 7 });
    expect(result.stats.sources.linear).toBeUndefined(); // still off
    expect(result.stats.ranking).toMatchObject({ ranked: expect.any(Number) });
    expect(result.stats.sourceErrors).toEqual([]);

    const email = renderDigest({ items: [], total: 0, threshold: 60, newBoards: ["Anthropic", "Fullscript"] });
    expect(email.text).toContain("Now watching 2 new startup job boards found through YC: Anthropic and Fullscript.");
  });

  it("keeps going when the YC list can't be fetched, and marks the run partial", async () => {
    const result = await runWorker({
      db,
      fetchFn: fakeWeb({ ...web(), [YC_HIRING_URL]: 500 }),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 1,
      maxToScore: 0,
      discovery: DEFAULT_DISCOVERY,
    });
    expect(result.stats.discovery).toEqual({ failed: expect.stringMatching(/HTTP 500/) });
    expect(result.status).toBe("partial");
  });
});
