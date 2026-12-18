import { describe, expect, it } from "vitest";
import { classifyJobUrl, JobInputError, jobFromText, jobFromUrl, parseSalary, PastedJobSource, SAMPLE_JOBS, SampleJobsSource } from "../src/index";

const POSTING = `Senior Data Engineer at Fogline
Location: Remote (US)

Requirements
- 5+ years of Python
- Airflow and dbt

Compensation
$150,000 - $180,000 base salary.`;

function fakeFetch(routes: Record<string, unknown>) {
  const seen: string[] = [];
  const fn = async (url: string) => {
    seen.push(url);
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  };
  return Object.assign(fn, { seen });
}

describe("sample jobs", () => {
  it("has 15 valid postings with unique ids and requirement sections", async () => {
    const jobs = await new SampleJobsSource().fetchJobs();
    expect(jobs).toHaveLength(15);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(15);
    for (const j of jobs) expect(j.description).toMatch(/^Requirements$/m);
    expect(SAMPLE_JOBS).toBe(jobs);
  });
});

describe("classifyJobUrl", () => {
  it("recognizes boards with public APIs", () => {
    expect(classifyJobUrl("https://boards.greenhouse.io/acme/jobs/123")).toEqual({ kind: "greenhouse", board: "acme", id: "123" });
    expect(classifyJobUrl("https://job-boards.greenhouse.io/acme/jobs/456?gh_src=x")).toEqual({ kind: "greenhouse", board: "acme", id: "456" });
    expect(classifyJobUrl("https://jobs.lever.co/acme/abc-def")).toEqual({ kind: "lever", site: "acme", id: "abc-def" });
    expect(classifyJobUrl("https://jobs.ashbyhq.com/acme/uuid-1")).toEqual({ kind: "ashby", board: "acme", id: "uuid-1" });
    expect(classifyJobUrl("https://www.linkedin.com/jobs/view/1").kind).toBe("linkedin");
    expect(classifyJobUrl("https://acme.example/careers/1").kind).toBe("web");
  });

  it("rejects things that aren't web links", () => {
    expect(() => classifyJobUrl("not a url")).toThrow(JobInputError);
    expect(() => classifyJobUrl("ftp://example.com/x")).toThrow(JobInputError);
  });
});

describe("jobFromUrl", () => {
  it("never fetches LinkedIn: it asks for the text instead", async () => {
    const fetchFn = fakeFetch({});
    await expect(jobFromUrl("https://www.linkedin.com/jobs/view/123", fetchFn)).rejects.toThrow(/paste/i);
    expect(fetchFn.seen).toEqual([]);
  });

  it("reads a Greenhouse posting through the public job API", async () => {
    const fetchFn = fakeFetch({
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs/42": {
        title: "Backend Engineer",
        content: "&lt;h3&gt;Requirements&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Go and Postgres&lt;/li&gt;&lt;li&gt;Remote friendly team, $140,000 - $170,000&lt;/li&gt;&lt;/ul&gt;",
        absolute_url: "https://boards.greenhouse.io/acme/jobs/42",
        location: { name: "Remote" },
        company_name: "Acme",
      },
    });
    const job = await jobFromUrl("https://boards.greenhouse.io/acme/jobs/42", fetchFn);
    expect(job).toMatchObject({ title: "Backend Engineer", company: "Acme", remote: true, source: "Greenhouse", salary: { min: 140000, max: 170000, period: "year" } });
    expect(job.description).toContain("- Go and Postgres");
  });

  it("reads Lever and Ashby postings", async () => {
    const fetchFn = fakeFetch({
      "https://api.lever.co/v0/postings/acme/p1?mode=json": {
        text: "Designer",
        hostedUrl: "https://jobs.lever.co/acme/p1",
        description: "<p>We design things for people who build things every day.</p>",
        lists: [{ text: "Requirements", content: "<li>Figma</li>" }],
        categories: { location: "New York", commitment: "Contract" },
      },
      "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true": {
        jobs: [{ id: "a1", title: "Analyst", location: "Remote", isRemote: true, descriptionHtml: "<p>Requirements</p><ul><li>SQL and dbt for our analytics team</li></ul>" }],
      },
    });
    const lever = await jobFromUrl("https://jobs.lever.co/acme/p1", fetchFn);
    expect(lever).toMatchObject({ title: "Designer", company: "Acme", employmentType: "contract", source: "Lever" });
    const ashby = await jobFromUrl("https://jobs.ashbyhq.com/acme/a1", fetchFn);
    expect(ashby).toMatchObject({ title: "Analyst", remote: true, source: "Ashby" });
    await expect(jobFromUrl("https://jobs.ashbyhq.com/acme/gone", fetchFn)).rejects.toThrow(/no longer listed/);
  });

  it("explains a failed fetch instead of throwing a raw error", async () => {
    await expect(jobFromUrl("https://boards.greenhouse.io/acme/jobs/9", fakeFetch({}))).rejects.toThrow(/404.*paste/i);
  });
});

describe("jobFromText", () => {
  it("takes the title, company, location and pay from pasted text", () => {
    const job = jobFromText(POSTING);
    expect(job).toMatchObject({ title: "Senior Data Engineer", company: "Fogline", location: "Remote (US)", remote: true, source: "Pasted" });
    expect(job.salary).toEqual({ min: 150000, max: 180000, period: "year" });
    expect(job.id).toMatch(/^pasted-/);
    expect(jobFromText(POSTING).id).toBe(job.id);
  });

  it("rejects text too short to match", () => {
    expect(() => jobFromText("Engineer wanted")).toThrow(JobInputError);
  });

  it("is what PastedJobSource returns, preferring text over a link", async () => {
    const jobs = await new PastedJobSource({ text: POSTING, url: "https://www.linkedin.com/jobs/view/1" }).fetchJobs();
    expect(jobs[0]!.url).toBe("https://www.linkedin.com/jobs/view/1");
    await expect(new PastedJobSource({}).fetchJobs()).rejects.toThrow(JobInputError);
  });
});

describe("parseSalary", () => {
  it("reads annual, k-suffixed and hourly ranges", () => {
    expect(parseSalary("$120k – $150k")).toEqual({ min: 120000, max: 150000, period: "year" });
    expect(parseSalary("$85 - $100 per hour")).toEqual({ min: 85, max: 100, period: "hour" });
    expect(parseSalary("Competitive pay")).toBeNull();
  });
});
