import { SourcesFileSchema, sourceConfig } from "@outcome/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ashbyBoardUrl, parseAshbyBoard } from "../src/sources/ashby";
import { SourceFetchError } from "../src/sources/http";
import { fetchSource } from "../src/sources/index";
import { leverSiteUrl, parseLeverSite } from "../src/sources/lever";
import { parsePay } from "../src/ranking/extract";
import { HIMALAYAS_ATTRIBUTION, HIMALAYAS_SEARCH_URL, fetchHimalayas, parseHimalayas } from "../src/sources/himalayas";
import { JOBICY_ATTRIBUTION, JOBICY_URL, fetchJobicy, parseJobicy } from "../src/sources/jobicy";
import { REMOTEOK_ATTRIBUTION, REMOTEOK_URL, parseRemoteOk } from "../src/sources/remoteok";
import { REMOTIVE_ATTRIBUTION, REMOTIVE_URL, parseRemotive } from "../src/sources/remotive";
import { fakeFetch, readFixture } from "./helpers";

const ashby = () => readFixture("ashby/linear-jobs.json");
const lever = () => readFixture<unknown[]>("lever/postings.json");
const lines = (text: string) => text.split("\n");

describe("Ashby source", () => {
  it("normalizes listed jobs, skips unlisted ones, and reports invalid ones", () => {
    const { postings, invalid } = parseAshbyBoard(ashby(), "Linear");
    expect(postings.map((p) => p.title)).toEqual([
      "Senior / Staff Product Engineer",
      "Product Engineer",
      "Senior / Staff Fullstack Engineer",
    ]);
    expect(invalid).toEqual([{ id: "broken-test-0002", issues: expect.arrayContaining([expect.stringMatching(/^title/)]) }]);

    const [first] = postings;
    expect(first).toMatchObject({
      company: "Linear",
      location: "Remote | North America",
      url: expect.stringMatching(/^https:\/\/jobs\.ashbyhq\.com\/linear\//),
    });
    // The Apply button goes straight to the form.
    expect(first!.applyUrl).toBe(`${first!.url}/application`);
    expect(first!.firstPublishedAt).toBeInstanceOf(Date);
    expect(first!.descriptionText.split("\n").length).toBeGreaterThan(10);
  });

  it("writes pay and employment type as lines the ranker can read and quote", () => {
    const [first] = parseAshbyBoard(ashby(), "Linear").postings;
    expect(first!.descriptionText).toContain("Employment type: Full-time");
    expect(first!.descriptionText).toContain("Compensation: $240K – $320K • Offers Equity");
    expect(parsePay(lines(first!.descriptionText))).toMatchObject({ kind: "annual", low: 240000, high: 320000 });
  });

  it("rejects a response without a jobs array", () => {
    expect(() => parseAshbyBoard({ error: "nope" }, "x")).toThrow(SourceFetchError);
  });
});

describe("Lever source", () => {
  it("normalizes postings, joining lists and additional text, and reports invalid ones", () => {
    const { postings, invalid } = parseLeverSite(lever(), "Fullscript");
    expect(postings).toHaveLength(3);
    expect(invalid).toEqual([{ id: "broken-test-0003", issues: expect.arrayContaining([expect.stringMatching(/^hostedUrl/)]) }]);

    const [remote, withLists, salaried] = postings;
    expect(remote).toMatchObject({ company: "Fullscript", location: "Remote | Ottawa, ON | Toronto, ON | Calgary, AB" });
    expect(remote!.applyUrl).toBe(`${remote!.url}/apply`);
    expect(withLists!.descriptionText.split("\n").length).toBeGreaterThan(10);
    expect(salaried!.location).toBe("Hybrid | Atlanta, Georgia");
    expect(salaried!.descriptionText).toContain("Salary: $85,000 - $175,000 per year");
    expect(parsePay(lines(salaried!.descriptionText))).toMatchObject({ kind: "annual", low: 85000, high: 175000 });
  });

  it("reports Lever's error message when a site doesn't exist", () => {
    expect(() => parseLeverSite({ ok: false, error: "Document not found" }, "x")).toThrow(/Document not found/);
  });

  it("marks contract commitments so the ranker can tell", () => {
    const [p] = lever() as Record<string, unknown>[];
    const contract = { ...p, categories: { ...(p!.categories as object), commitment: "Contract" } };
    const { postings } = parseLeverSite([contract], "Acme");
    expect(postings[0]!.descriptionText).toContain("Employment type: Contract role (Contract)");
  });
});

describe("sources.yaml", () => {
  it("accepts each source type with its own field, and rejects the wrong field", () => {
    const file = SourcesFileSchema.parse({
      sources: [
        { type: "greenhouse", name: "anthropic", board_token: "anthropic" },
        { type: "ashby", name: "linear", board: "linear", company: "Linear", size: "~150" },
        { type: "lever", name: "fullscript", site: "fullscript", enabled: false },
      ],
    });
    expect(file.sources.map(sourceConfig)).toEqual([
      { boardToken: "anthropic", company: null, size: null },
      { board: "linear", company: "Linear", size: "~150" },
      { site: "fullscript", company: null, size: null },
    ]);
    expect(() => SourcesFileSchema.parse({ sources: [{ type: "ashby", name: "x", board_token: "x" }] })).toThrow();
    expect(() =>
      SourcesFileSchema.parse({ sources: [{ type: "ashby", name: "x", board: "x" }, { type: "ashby", name: "x", board: "y" }] }),
    ).toThrow(/duplicate source .*ashby\/x/);
  });
});

describe("fetchSource", () => {
  const row = (type: string, config: Record<string, unknown>) =>
    ({ id: 1, type, name: "acme", config, enabled: true, lastFetchedAt: null, createdAt: new Date() }) as never;

  it("calls each API once at its public URL", async () => {
    const a = fakeFetch(ashby());
    await fetchSource(row("ashby", { board: "linear" }), a);
    expect(a.calls).toEqual([ashbyBoardUrl("linear")]);

    const l = fakeFetch(lever());
    await fetchSource(row("lever", { site: "fullscript" }), l);
    expect(l.calls).toEqual([leverSiteUrl("fullscript")]);
  });

  it("uses the company name from sources.yaml when given", async () => {
    const { postings } = await fetchSource(row("ashby", { board: "linear", company: "Linear Orbit" }), fakeFetch(ashby()));
    expect(new Set(postings.map((p) => p.company))).toEqual(new Set(["Linear Orbit"]));
  });

  it("raises a clear error on HTTP failure", async () => {
    await expect(fetchSource(row("lever", { site: "gone" }), fakeFetch({}, 404))).rejects.toThrow(
      'Lever site "gone" returned HTTP 404',
    );
  });
});

describe("Remotive source", () => {
  const remotive = () => readFixture("remotive/remote-jobs.json");

  it("normalizes jobs as remote, with region, pay, type and attribution as quotable lines", () => {
    const { postings, invalid } = parseRemotive(remotive());
    expect(postings).toHaveLength(4);
    expect(invalid).toHaveLength(1);
    const [first] = postings;
    expect(first).toMatchObject({
      company: "VXI Global Solutions",
      location: "Remote | USA",
      url: expect.stringMatching(/^https:\/\/remotive\.com\//),
    });
    expect(first!.descriptionText).toContain("Employment type: Full-time");
    expect(first!.descriptionText).toContain("Salary: $25k - $35k");
    expect(parsePay(lines(first!.descriptionText))).toMatchObject({ kind: "annual", low: 25000, high: 35000 });
    // Remotive's terms: link back and name Remotive as the source.
    for (const p of postings) expect(p.descriptionText).toContain(REMOTIVE_ATTRIBUTION);
  });

  it("makes one request per run", async () => {
    const f = fakeFetch(remotive());
    const row = { id: 1, type: "remotive", name: "remotive", config: {}, enabled: true, lastFetchedAt: null, createdAt: new Date() };
    await fetchSource(row as never, f);
    expect(f.calls).toEqual([REMOTIVE_URL]);
  });
});

describe("remote job boards", () => {
  // The recorded samples are from 2026-12-10; expiry checks use the clock.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());
  const row = (type: string, config: object = {}) => ({ id: 1, type, name: type, config, enabled: true, lastFetchedAt: null, createdAt: new Date() });

  it("Remote OK: skips the legal notice, keeps its link, names it, and reads pay and place", async () => {
    const body = readFixture<unknown[]>("remoteok/api.json");
    const { postings, invalid } = parseRemoteOk(body);
    expect(invalid).toEqual([]);
    expect(postings).toHaveLength(body.length - 1);
    const [first] = postings;
    expect(first).toMatchObject({
      externalId: "1138822",
      title: "Senior Platform Engineer, Postgres Branching",
      company: "ClickHouse",
      location: "Remote | US Only",
      url: expect.stringMatching(/^https:\/\/remoteOK\.com\/remote-jobs\//i),
      firstPublishedAt: new Date("2026-12-09T18:40:16Z"),
    });
    expect(first!.applyUrl).toBe(first!.url);
    expect(lines(first!.descriptionText)).toEqual(expect.arrayContaining(["Salary: $170,000 - $250,000 a year", REMOTEOK_ATTRIBUTION]));
    const f = fakeFetch(body);
    await fetchSource(row("remoteok") as never, f);
    expect(f.calls).toEqual([REMOTEOK_URL]);
  });

  it("Himalayas: searches once per role, US only, keeps the apply link unchanged, and drops expired jobs", async () => {
    const body = readFixture<{ jobs: { expiryDate: number }[] }>("himalayas/search.json");
    const { postings } = parseHimalayas(body);
    expect(postings).toHaveLength(3);
    const [first] = postings;
    expect(first).toMatchObject({
      title: "Lead Fleet Engineer [Remote]",
      company: "EDF Renewables North America",
      location: "Remote | United States",
      url: "https://himalayas.app/companies/edf-renewables-north-america/jobs/lead-fleet-engineer-remote",
      applyUrl: (body.jobs[0] as unknown as { applicationLink: string }).applicationLink,
      firstPublishedAt: new Date(1796931075 * 1000),
    });
    expect(first!.descriptionText).toContain(HIMALAYAS_ATTRIBUTION);
    expect(first!.descriptionText).toContain("Salary: USD 107,200 - 178,600 a year");

    const expired = { ...body, jobs: [{ ...body.jobs[0], expiryDate: 1 }] };
    expect(parseHimalayas(expired).postings).toEqual([]);

    const f = fakeFetch(body);
    const result = await fetchHimalayas({ fetchFn: f, queries: ["solutions engineer", "sales engineer"], pauseMs: 0 });
    expect(f.calls).toHaveLength(2);
    expect(f.calls.every((u) => u.startsWith(`${HIMALAYAS_SEARCH_URL}?`) && new URL(u).searchParams.get("country") === "US")).toBe(true);
    expect(new URL(f.calls[1]!).searchParams.get("q")).toBe("sales engineer");
    expect(result.postings).toHaveLength(3); // the same jobs from both searches count once
  });

  it("Jobicy: US jobs, its own link for Apply, credit, pay; stops paging at old jobs", async () => {
    const body = readFixture("jobicy/jobs.json");
    const { postings, invalid } = parseJobicy(body);
    expect(invalid).toEqual([]);
    expect(postings[0]).toMatchObject({
      externalId: "168393",
      title: "Engineering Manager, Rewards",
      location: "Remote | EMEA, USA",
      url: "https://jobicy.com/jobs/168393-engineering-manager-rewards",
      applyUrl: "https://jobicy.com/jobs/168393-engineering-manager-rewards",
      firstPublishedAt: new Date("2026-12-10T16:00:21Z"),
    });
    expect(lines(postings[0]!.descriptionText)).toEqual(expect.arrayContaining(["Salary: USD 185,000 - 261,000 a year", JOBICY_ATTRIBUTION]));

    const f = fakeFetch(body);
    await fetchJobicy({ fetchFn: f, now: new Date("2026-12-20T00:00:00Z") });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toBe(`${JOBICY_URL}?count=100&geo=usa`);
  });

  it("accepts the new boards in sources.yaml", () => {
    const file = SourcesFileSchema.parse({
      sources: [
        { type: "remoteok", name: "remoteok" },
        { type: "jobicy", name: "jobicy" },
        { type: "himalayas", name: "himalayas", queries: ["solutions engineer"] },
      ],
    });
    expect(file.sources.map(sourceConfig)).toEqual([{ size: null }, { size: null }, { queries: ["solutions engineer"], size: null }]);
  });
});
