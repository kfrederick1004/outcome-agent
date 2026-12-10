import { SourcesFileSchema, sourceConfig } from "@outcome/db";
import { describe, expect, it } from "vitest";
import { ashbyBoardUrl, parseAshbyBoard } from "../src/sources/ashby";
import { SourceFetchError } from "../src/sources/http";
import { fetchSource } from "../src/sources/index";
import { leverSiteUrl, parseLeverSite } from "../src/sources/lever";
import { parsePay } from "../src/ranking/extract";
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
