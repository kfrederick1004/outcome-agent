import { describe, expect, it } from "vitest";
import {
  SourceFetchError,
  fetchGreenhouseBoard,
  greenhouseBoardUrl,
  parseGreenhouseBoard,
} from "../src/sources/greenhouse";
import { htmlToText } from "../src/text";
import { fakeFetch, greenhouseFixture } from "./helpers";

describe("htmlToText", () => {
  it("puts paragraphs and list items on their own lines and decodes entities", () => {
    const html =
      "<h2><strong>About</strong></h2><p>We build&nbsp;tools &amp; things.</p><ul><li>TypeScript</li><li><p>Postgres</p></li></ul><p>Pay: <span>$100</span><span>—</span><span>$200</span></p>";
    expect(htmlToText(html)).toBe("About\nWe build tools & things.\n- TypeScript\n- Postgres\nPay: $100 — $200");
  });

  it("drops script and style blocks", () => {
    expect(htmlToText("<style>p{}</style><p>Hi</p><script>alert(1)</script>")).toBe("Hi");
  });
});

describe("Greenhouse source", () => {
  it("normalizes the recorded board", () => {
    const { postings, invalid } = parseGreenhouseBoard(greenhouseFixture(), "anthropic");
    expect(invalid).toEqual([]);
    expect(postings).toHaveLength(7);

    const fullStack = postings.find((p) => p.externalId === "5174743008")!;
    expect(fullStack).toMatchObject({
      title: "Senior Software Engineer, Full-stack",
      company: "Anthropic",
      location: "San Francisco, CA | New York City, NY | Seattle, WA",
      url: "https://job-boards.greenhouse.io/anthropic/jobs/5174743008",
    });
    expect(fullStack.sourceUpdatedAt).toBeInstanceOf(Date);
    expect(fullStack.descriptionText).not.toMatch(/<[a-z/]|&lt;|&amp;|&nbsp;/i);
    expect(fullStack.descriptionText).toMatch(/^About Anthropic$/m);
    expect(fullStack.descriptionText).toMatch(/\$\d{3},\d{3}/);
    expect(fullStack.descriptionText.split("\n").length).toBeGreaterThan(20);
  });

  it("skips jobs that fail validation and reports why", () => {
    const fixture = greenhouseFixture();
    fixture.jobs.push({ id: "not-a-number", title: "", content: "x" });
    const { postings, invalid } = parseGreenhouseBoard(fixture, "anthropic");
    expect(postings).toHaveLength(7);
    expect(invalid).toHaveLength(1);
    expect(invalid[0]!.issues.join(" ")).toMatch(/id/);
  });

  it("falls back to the board name when the job has no company", () => {
    const fixture = greenhouseFixture();
    delete fixture.jobs[0]!.company_name;
    expect(parseGreenhouseBoard(fixture, "acme").postings[0]!.company).toBe("acme");
  });

  it("rejects a response without a jobs array", () => {
    expect(() => parseGreenhouseBoard({ error: "nope" }, "x")).toThrow(SourceFetchError);
  });

  it("fetches the public board API once", async () => {
    const fetchFn = fakeFetch(greenhouseFixture());
    const result = await fetchGreenhouseBoard("anthropic", { fetchFn });
    expect(fetchFn.calls).toEqual([greenhouseBoardUrl("anthropic")]);
    expect(fetchFn.calls[0]).toBe("https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true");
    expect(result.postings).toHaveLength(7);
  });

  it("raises a clear error on HTTP failure", async () => {
    await expect(fetchGreenhouseBoard("missing", { fetchFn: fakeFetch({}, 404) })).rejects.toThrow(
      /"missing" returned HTTP 404/,
    );
  });
});
