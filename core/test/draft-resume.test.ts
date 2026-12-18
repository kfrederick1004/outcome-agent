import { describe, expect, it } from "vitest";
import {
  ClaudeDrafter,
  KeywordMatcher,
  profileFromExtraction,
  profileFromResume,
  profileFromResumeText,
  ResumeParseError,
  SAMPLE_JOBS,
  SAMPLE_PROFILES,
  TemplateDrafter,
  type StructuredCaller,
} from "../src/index";

const maya = SAMPLE_PROFILES["fullstack-engineer"];
const job = SAMPLE_JOBS.find((j) => j.id === "j01")!;
const match = new KeywordMatcher(() => new Date("2026-12-18")).matchSync(maya, job);

const RESUME = `Taylor Brooks
taylor@example.com

Senior Backend Engineer at Northpeak, Jan 2021 – Present
- Built Node.js and PostgreSQL services handling 3M API requests a day
- Led migration from REST to GraphQL

Software Engineer, Fablewood, Jun 2017 – Dec 2020
- Wrote Python ETL jobs and React admin tools
- Added automated testing and CI/CD`;

describe("TemplateDrafter", () => {
  it("writes to the posting's named contact and uses only the profile's own accomplishments", () => {
    const d = new TemplateDrafter().draftSync(maya, job, match);
    expect(d.to).toEqual({ name: "Dana Whitfield", title: "Engineering Manager" });
    expect(d.body.startsWith("Hi Dana,")).toBe(true);
    expect(d.body).toContain("Senior Full-Stack Engineer role at Harborview Software");
    expect(d.body.trim().endsWith("Maya")).toBe(true);
    const highlights = maya.experience.flatMap((e) => e.highlights);
    for (const b of d.bullets) expect(highlights.some((h) => b.startsWith(h))).toBe(true);
    expect(d.engine).toBe("template");
  });

  it("greets generically when the posting names nobody", () => {
    const d = new TemplateDrafter().draftSync(maya, { ...job, contact: null }, match);
    expect(d.body.startsWith("Hi there,")).toBe(true);
  });
});

describe("ClaudeDrafter", () => {
  it("asks the drafting model with fallbacks on, and validates the draft", async () => {
    const call: StructuredCaller = async (req) => {
      expect(req).toMatchObject({ model: "claude-opus-5-5", fallbacks: true, effort: "medium" });
      expect(req.user).toContain("<contact>Dana Whitfield, Engineering Manager</contact>");
      return {
        output: { subject: "Full-stack role at Harborview", body: "Hi Dana,\n\nI'm interested in the Senior Full-Stack Engineer role and have rebuilt an invoicing product in React and Node.js.\n\nMaya", bullets: ["Led a team of 3"] },
        model: "claude-opus-5-5",
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    };
    const d = await new ClaudeDrafter(call, { model: "claude-opus-5-5", maxTokens: 3000 }).draft(maya, job, match);
    expect(d).toMatchObject({ subject: "Full-stack role at Harborview", engine: "claude:claude-opus-5-5", to: { name: "Dana Whitfield" } });
  });
});

describe("resume to profile", () => {
  it("reads jobs, dates, bullets and known skills without Claude", () => {
    const p = profileFromResumeText(RESUME, new Date("2026-12-18"));
    expect(p.name).toBe("Taylor Brooks");
    expect(p.contact.email).toBe("taylor@example.com");
    expect(p.experience.map((e) => [e.title, e.company, e.start, e.end])).toEqual([
      ["Senior Backend Engineer", "Northpeak", "2021-01", null],
      ["Software Engineer", "Fablewood", "2017-06", "2020-12"],
    ]);
    expect(p.skills).toEqual(expect.arrayContaining(["Node.js", "PostgreSQL", "GraphQL", "Python", "React"]));
    expect(p.headline).toBe("Senior Backend Engineer with 9 years of experience");
  });

  it("explains when it can't find jobs", () => {
    expect(() => profileFromResumeText("x".repeat(300))).toThrow(ResumeParseError);
  });

  it("validates Claude's extraction and drops malformed fields instead of failing", () => {
    const p = profileFromExtraction({
      name: "Taylor Brooks",
      headline: "Backend engineer with 9 years",
      summary: null,
      contact: { email: "not-an-email", phone: null, location: "Austin, TX", website: "nope", linkedin: null, github: "https://github.com/example" },
      targetRoles: [],
      employmentTypes: [],
      locations: { preferred: [], remote: "open" },
      skills: ["Go", " "],
      experience: [
        { company: "Northpeak", title: "Engineer", start: "2021-01", end: "present", location: null, highlights: ["Built APIs"], skills: ["Postgres"] },
        { company: "Bad", title: "Dates", start: "sometime", end: null, location: null, highlights: ["x"], skills: [] },
      ],
      education: [],
    });
    expect(p.contact).toEqual({ location: "Austin, TX", github: "https://github.com/example" });
    expect(p.experience).toHaveLength(1);
    expect(p.experience[0]!.end).toBeNull();
    expect(p.targetRoles).toEqual(["Engineer"]);
    expect(p.skills).toEqual(["Go", "Postgres"]);
  });

  it("calls Claude with the resume model and returns a valid profile", async () => {
    const call: StructuredCaller = async (req) => {
      expect(req.user).toContain("Taylor Brooks");
      return {
        output: {
          name: "Taylor Brooks", headline: "Backend engineer", summary: null,
          contact: { email: "taylor@example.com", phone: null, location: null, website: null, linkedin: null, github: null },
          targetRoles: ["Backend Engineer"], employmentTypes: ["full_time"], locations: { preferred: [], remote: "open" }, skills: ["Node.js"],
          experience: [{ company: "Northpeak", title: "Senior Backend Engineer", start: "2021-01", end: null, location: null, highlights: ["Built services"], skills: [] }],
          education: [],
        },
        model: "claude-haiku-5-5", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 },
      };
    };
    const p = await profileFromResume(RESUME.repeat(2), call, { model: "claude-haiku-5-5", maxTokens: 4000 });
    expect(p.targetRoles).toEqual(["Backend Engineer"]);
  });
});
