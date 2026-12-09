import { describe, expect, it } from "vitest";
import {
  HN_SEARCH_URL,
  NO_TITLE,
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
  ])("parses the header %s", (header, expected) => {
    expect(parseHeader(header)).toMatchObject(expected);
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
