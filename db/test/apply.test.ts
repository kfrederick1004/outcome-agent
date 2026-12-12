import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ProfileFileSchema,
  applicationStatuses,
  applications,
  buildPacket,
  events,
  getMatch,
  markApplied,
  parseYamlFile,
  postings,
  profileFacts,
  recordOpened,
  scores,
  seed,
  settings,
  sources,
  unmarkApplied,
  type Db,
  type ProfileFile,
} from "../src/index";
import { createTestDb } from "../src/testing";

const examplePath = fileURLToPath(new URL("../../profile.example.yaml", import.meta.url));
const exampleProfile = () => parseYamlFile(examplePath, readFileSync(examplePath, "utf8"), ProfileFileSchema);

async function addPosting(db: Db, opts: { applyUrl?: string | null; employmentType?: string; payScore?: number } = {}) {
  const [source] = await db.insert(sources).values({ type: "ashby", name: "acme", config: { board: "acme" } }).returning();
  const [posting] = await db
    .insert(postings)
    .values({
      sourceId: source!.id,
      externalId: "job-1",
      url: "https://jobs.ashbyhq.com/acme/job-1",
      applyUrl: opts.applyUrl === undefined ? "https://jobs.ashbyhq.com/acme/job-1/application" : opts.applyUrl,
      title: "Senior Backend Engineer",
      company: "Acme",
      location: "Remote (US)",
      descriptionText: "We use TypeScript and Postgres.\nCompensation: $180K – $210K",
      contentHash: "h1",
      raw: {},
    })
    .returning();
  await db.insert(scores).values({
    postingId: posting!.id,
    model: "local:test",
    promptVersion: "ranker.v3",
    profileHash: "p",
    overall: 82,
    subScores: { skills: 85, seniority: 90, domain: 70, location: 100, pay: opts.payScore ?? 100 },
    reasons: [
      {
        polarity: "strength",
        dimension: "skills",
        claim: "Matches TypeScript",
        postingQuote: "We use TypeScript and Postgres.",
        factKeys: ["skill-typescript-node", "skill-postgres"],
      },
      { polarity: "strength", dimension: "location", claim: "Remote", postingQuote: "Remote (US)", factKeys: ["pref-location"] },
      { polarity: "strength", dimension: "pay", claim: "Pay meets your floor", postingQuote: "Compensation: $180K – $210K", factKeys: [] },
    ],
    employmentType: opts.employmentType ?? "full_time",
    summary: "Strong fit.",
  });
  return posting!.id;
}

describe("apply packet", () => {
  let db: Db;
  let close: () => Promise<void>;
  let profile: ProfileFile;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    profile = exampleProfile();
  });
  afterEach(() => close());

  it("keeps your contact details in settings, never in profile facts", async () => {
    await seed(db, profile);
    const facts = await db.select().from(profileFacts);
    expect(JSON.stringify(facts)).not.toContain(profile.applicant!.phone);
    expect((await db.select().from(settings))[0]).toMatchObject({ key: "applicant", value: { email: "sam@example.com" } });

    await seed(db, { ...profile, applicant: undefined });
    expect(await db.select().from(settings)).toEqual([]);
  });

  it("opens the form itself when the board gives a link to it, else the posting", async () => {
    await seed(db, profile);
    const id = await addPosting(db);
    expect((await getMatch(db, id))!.posting.applyUrl).toBe("https://jobs.ashbyhq.com/acme/job-1/application");
    await db.update(postings).set({ applyUrl: null });
    expect((await getMatch(db, id))!.posting.applyUrl).toBe("https://jobs.ashbyhq.com/acme/job-1");
    expect(await getMatch(db, 9999)).toBeNull();
  });

  it("drafts answers from the score's evidence, your preferences and your details", async () => {
    await seed(db, profile);
    const packet = buildPacket((await getMatch(db, await addPosting(db)))!);
    const answer = (id: string) => packet.answers.find((a) => a.id === id)?.answer;

    expect(packet.contact).toContainEqual({ label: "Phone", value: "+1 512 555 0100" });
    expect(packet.missing).toEqual([]);
    expect(answer("why")).toContain('You\'re looking for "We use TypeScript and Postgres." 8 years of production TypeScript');
    // Preference facts are evidence for logistics, not experience.
    expect(answer("experience")).not.toMatch(/Based in Austin/);
    expect(answer("experience")!.split("\n")).toHaveLength(2);
    expect(answer("pay")).toBe(
      'I\'m looking for a base salary of $170,000 or more, depending on the full package. The posted range ("Compensation: $180K – $210K") works for me.',
    );
    expect(answer("authorization")).toBe("Yes, US citizen. I don't need visa sponsorship.");
    expect(answer("location")).toBe("I'm based in Austin, TX. I'm not looking to relocate.");
    expect(answer("saved:How did you hear about us?")).toBe("Your careers page");
    expect(answer("cover")).toMatch(/^Hi Acme team,\n\nI'm applying for the Senior Backend Engineer role\./);
    expect(answer("cover")).toMatch(/Sam Example$/);
  });

  it("quotes your rate for contracts, and leaves out a posted range below your floor", async () => {
    await seed(db, profile);
    const packet = buildPacket((await getMatch(db, await addPosting(db, { employmentType: "contract", payScore: 30 })))!);
    expect(packet.answers.find((a) => a.id === "pay")!.answer).toBe("My rate is $95/hour or more, depending on scope.");
  });

  it("lists the details you haven't given, and still drafts what it can", async () => {
    await seed(db, { ...profile, applicant: undefined });
    const packet = buildPacket((await getMatch(db, await addPosting(db)))!);
    expect(packet.contact).toEqual([]);
    expect(packet.missing).toContain("work_authorization");
    expect(packet.answers.map((a) => a.id)).toEqual(["why", "experience", "pay", "cover"]);
  });

  it("records opening the form, marking it applied with your answers, and undoing that", async () => {
    await seed(db, profile);
    const id = await addPosting(db);
    await recordOpened(db, id, null);
    await recordOpened(db, id, null);
    expect((await applicationStatuses(db)).get(id)).toEqual({ status: "opened", appliedAt: null });

    const answers = [{ id: "why", question: "Why?", answer: "Because." }];
    await markApplied(db, id, { resumeVersionId: null, answers });
    const [app] = await db.select().from(applications);
    expect(app).toMatchObject({ status: "applied", answers, appliedAt: expect.any(Date) });

    // Opening the form again doesn't undo "applied".
    await recordOpened(db, id, null);
    expect((await db.select().from(applications))[0]!.status).toBe("applied");

    await unmarkApplied(db, id);
    expect((await db.select().from(applications))[0]).toMatchObject({ status: "opened", appliedAt: null });
    expect((await db.select().from(events)).map((e) => e.kind)).toEqual([
      "application_opened",
      "application_opened",
      "application_submitted",
      "application_opened",
      "application_unsubmitted",
    ]);
  });
});
