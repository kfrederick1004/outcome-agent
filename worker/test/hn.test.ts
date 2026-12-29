import { describe, expect, it } from "vitest";
import {
  HN_SEARCH_URL,
  NO_TITLE,
  UNKNOWN_COMPANY,
  hnItemUrl,
  latestHiringThread,
  normalizeHnComment,
  parseHeader,
  parseHnThread,
} from "../src/sources/hn";
import { SourceFetchError } from "../src/sources/http";
import { fetchSource } from "../src/sources/index";
import { normalizeForMatch } from "../src/text";
import { readFixture } from "./helpers";

const thread = () => readFixture("hn/whos-hiring-2026-12.json");
const search = () => readFixture("hn/search.json");

describe("HN Who's Hiring", () => {
  it("picks the newest 'Who is hiring?' thread, not 'Who wants to be hired?'", () => {
    expect(latestHiringThread(search())).toEqual({ id: "50716606", title: "Ask HN: Who is hiring? (December 2026)" });
    expect(() => latestHiringThread({ hits: [] })).toThrow(SourceFetchError);
  });

  it("turns each top-level comment into a posting and skips deleted ones and replies", () => {
    const { postings, invalid } = parseHnThread(thread());
    expect(invalid).toEqual([]);
    expect(postings).toHaveLength(7);
    const tasig = postings.find((p) => p.company === "Tasig")!;
    expect(tasig).toMatchObject({
      title: "Founding engineer, as an owner",
      location: "REMOTE (US; East Coast time preferred)",
      url: `https://news.ycombinator.com/item?id=${tasig.externalId}`,
    });
    expect(tasig.firstPublishedAt).toBeInstanceOf(Date);
    // The whole comment is the description, and the header line is quotable from it.
    expect(normalizeForMatch(tasig.descriptionText)).toContain(normalizeForMatch("Founding engineer, as an owner"));
  });

  it("finds the role in the text when the header doesn't name one, and says so when it can't", () => {
    const comment = {
      id: 42,
      created_at: "2026-12-01T17:00:00.000Z",
      text: "Acme | ONSITE | Austin, TX<p>We are hiring a Senior Platform Engineer to own our deploy pipeline.",
    };
    expect(normalizeHnComment(comment)).toMatchObject({ title: "Senior Platform Engineer", location: "ONSITE | Austin, TX" });

    // Shepherd's comment never names a role near the top.
    const shepherd = parseHnThread(thread()).postings.find((p) => p.company === "Shepherd")!;
    expect(shepherd).toMatchObject({ title: NO_TITLE, location: "ONSITE | San Francisco, CA & New York City, NY" });
  });

  it.each([
    ["Shepherd (Series B) | Senior SRE | NYC/SF ONSITE | Full-time", { company: "Shepherd", title: "Senior SRE", location: "NYC/SF ONSITE" }],
    [
      "BREAKFAST Studio | Senior Software Engineer | Brooklyn, NYC (ONSITE) | Full-time | $170k to $200k base | https://example.com",
      { company: "BREAKFAST Studio", title: "Senior Software Engineer", location: "Brooklyn, NYC (ONSITE)" },
    ],
    [
      "Pensa | Full Time | Founding AI/ML Lead | San Francisco (U.S. Person Required) | Making hardware easier to build.",
      { company: "Pensa", title: "Founding AI/ML Lead", location: "San Francisco (U.S. Person Required)" },
    ],
    [
      "Tether / Holepunch – Senior Node.js Software Engineer – 100% Remote Worldwide",
      { company: "Tether / Holepunch", title: "Senior Node.js Software Engineer", location: "100% Remote Worldwide" },
    ],
    [
      "*Thinkwell Is Hiring: AI Engineers, Full-Stack Developers | Remote (US)*",
      { company: "Thinkwell", location: "Remote (US)" },
    ],
    ["Mesmer | Founding Engineer | Berlin | ONSITE | QEMU", { company: "Mesmer", location: "Berlin | ONSITE" }],
    // Real headers from the December 2026 thread that used to be misread:
    [
      "Full Stack Engineer | Ajax | NYC Onsite | $210K–$270K + Equity",
      { company: "Ajax", title: "Full Stack Engineer", location: "NYC Onsite" },
    ],
    [
      "Zoo -- https://zoo.dev/ -- Los Angeles (hybrid) or US remote, all roles",
      { company: "Zoo", location: "Los Angeles (hybrid) or US remote, all roles" },
    ],
    [
      "Order Editing (Shopify app) <> orderediting.com <> Hiring a Senior Software Engineer",
      { company: "Order Editing", title: "Senior Software Engineer" },
    ],
    ["https://huq.io/ Senior Full Stack engineer, with geospatial experience. £80k", { company: "huq.io" }],
    [
      "Backed by Sequoia Capital, Peregrine is the operational AI platform powering decision making and operations SF / NYC / DC | In-office 4 days | $175,000 - $300,000",
      { company: "Peregrine", location: "In-office 4 days" },
    ],
    [
      "We are hiring for several roles at StudyTurtle, an edutainment brand building learning videos for Education.",
      { company: "StudyTurtle" },
    ],
    ["Software Engineer, Platform | We're Hiring (100% US Remote)", { company: UNKNOWN_COMPANY, title: "Software Engineer, Platform" }],
    ["Fortech Engineering | Full-Stack Software Developer | Waterloo, ON | REMOTE (Canada)", { company: "Fortech Engineering", title: "Full-Stack Software Developer" }],
  ])("parses the header %s", (header, expected) => {
    expect(parseHeader(header)).toMatchObject(expected);
  });

  it("skips comments about the thread, and names the company from a link when the header doesn't", () => {
    const base = { id: 1, author: "someone", created_at: "2026-12-01T16:00:00Z" };
    expect(
      normalizeHnComment({ ...base, text: "Interesting to see that two-thirds of the companies have some AI angle this year." }),
    ).toBeNull();
    const posting = normalizeHnComment({
      ...base,
      text: 'Software Engineer | Remote (US)<p>Apply at <a href="https://jobs.ashbyhq.com/x">our board</a>, learn more at <a href="https://www.acme.dev/about">acme.dev</a>',
    });
    expect(posting).toMatchObject({ company: "acme.dev", title: "Software Engineer", location: "Remote (US)" });
  });

  it("makes two requests: one search, one thread", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      const body = url === HN_SEARCH_URL ? search() : thread();
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    };
    const row = { id: 1, type: "hn_whos_hiring", name: "hn", config: {}, enabled: true, lastFetchedAt: null, createdAt: new Date() };
    const { postings } = await fetchSource(row as never, fetchFn);
    expect(calls).toEqual([HN_SEARCH_URL, hnItemUrl("50716606")]);
    expect(postings).toHaveLength(7);
  });
});
