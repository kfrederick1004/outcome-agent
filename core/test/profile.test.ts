import { describe, expect, it } from "vitest";
import { parseProfile, ProfileValidationError, SAMPLE_PROFILES, toProfileFile, yearsOfExperience } from "../src/index";

describe("profile schema", () => {
  it("accepts the three sample profiles", () => {
    expect(Object.keys(SAMPLE_PROFILES)).toEqual(["fullstack-engineer", "product-designer", "freelance-contractor"]);
    for (const p of Object.values(SAMPLE_PROFILES)) expect(parseProfile(p)).toEqual(p);
  });

  it("fills defaults for optional sections", () => {
    const p = parseProfile({
      name: "Test Person",
      headline: "Engineer",
      targetRoles: ["Engineer"],
      skills: ["Go"],
      experience: [{ company: "Acme", title: "Engineer", start: "2020-01", end: null, highlights: ["Built things"] }],
    });
    expect(p.locations).toEqual({ preferred: [], remote: "open" });
    expect(p.employmentTypes).toEqual(["full_time"]);
    expect(p.experience[0]!.skills).toEqual([]);
  });

  it("reports readable issues for bad data", () => {
    try {
      parseProfile({ name: "", targetRoles: [], skills: ["x"], experience: [{ company: "A", title: "B", start: "Jan 2020", end: null, highlights: [] }] });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ProfileValidationError);
      const issues = (err as ProfileValidationError).issues.join("\n");
      expect(issues).toContain("name");
      expect(issues).toContain("targetRoles");
      expect(issues).toContain("experience.0.start: use YYYY-MM or YYYY");
      expect(issues).toContain("experience.0.highlights");
    }
  });

  it("rejects unknown keys, so typos don't silently drop data", () => {
    expect(() => parseProfile({ ...SAMPLE_PROFILES["fullstack-engineer"], salary: 100 })).toThrow(ProfileValidationError);
  });
});

describe("yearsOfExperience", () => {
  it("counts overlapping roles once and open roles up to now", () => {
    const now = new Date("2025-01-01T00:00:00Z");
    const exp = (start: string, end: string | null) => ({ company: "A", title: "T", start, end, highlights: ["x"], skills: [] });
    expect(yearsOfExperience({ experience: [exp("2020-01", "2022-01"), exp("2021-01", "2023-01")] }, now)).toBe(3);
    expect(yearsOfExperience({ experience: [exp("2023-01", null)] }, now)).toBe(2);
  });
});

describe("toProfileFile", () => {
  it("turns a profile into worker facts, preferences and applicant details", () => {
    const file = toProfileFile(SAMPLE_PROFILES["freelance-contractor"]);
    expect(file.preferences).toMatchObject({ remote: true, prefer_remote: true, min_hourly_usd: 90, locations: [] });
    expect(file.applicant).toMatchObject({ name: "Alex Morgan", email: "alex.morgan@example.com" });
    const kinds = new Set(file.facts.map((f) => f.kind));
    expect([...kinds].sort()).toEqual(["achievement", "education", "role", "skill", "summary"]);
    const keys = file.facts.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(k))).toBe(true);
    // Contact details never become facts (facts reach ranking and Claude).
    expect(JSON.stringify(file.facts)).not.toContain("alex.morgan@example.com");
  });
});
