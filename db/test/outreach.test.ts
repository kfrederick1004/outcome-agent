import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GMAIL_SEND_URL,
  GOOGLE_TOKEN_URL,
  ProfileFileSchema,
  addBusinessDays,
  addContact,
  applications,
  contactsInPosting,
  createGmailDraftSender,
  discardDraft,
  draftOutreach,
  events,
  listOutbox,
  markApplied,
  markDraftSent,
  outboxCount,
  outreachDrafts,
  parseYamlFile,
  postings,
  recordOpened,
  scheduleFollowUps,
  scores,
  seed,
  sendDraft,
  sources,
  updateDraft,
  type Db,
  type DraftSender,
} from "../src/index";
import { createTestDb } from "../src/testing";

const examplePath = fileURLToPath(new URL("../../profile.example.yaml", import.meta.url));
const exampleProfile = () => parseYamlFile(examplePath, readFileSync(examplePath, "utf8"), ProfileFileSchema);

const POSTING_TEXT = [
  "We use TypeScript and Postgres.",
  "Questions? Reach Jane Doe <jane.doe@acme.dev> or jobs@acme.dev.",
  "Privacy: privacy@acme.dev",
].join("\n");

async function addPosting(db: Db, text = POSTING_TEXT) {
  const [source] = await db.insert(sources).values({ type: "ashby", name: "acme", config: { board: "acme" } }).returning();
  const [posting] = await db
    .insert(postings)
    .values({
      sourceId: source!.id,
      externalId: "job-1",
      url: "https://jobs.ashbyhq.com/acme/job-1",
      title: "Senior Backend Engineer",
      company: "Acme",
      descriptionText: text,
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
    subScores: { skills: 85, seniority: 90, domain: 70, location: 100, pay: null },
    reasons: [
      { polarity: "strength", dimension: "skills", claim: "TS", postingQuote: "We use TypeScript and Postgres.", factKeys: ["skill-postgres"] },
    ],
    employmentType: "full_time",
    summary: "Strong fit.",
  });
  return posting!.id;
}

function fakeSender(fail = false): DraftSender & { sent: { to: string; subject: string; threadId?: string | null }[] } {
  const sent: { to: string; subject: string; threadId?: string | null }[] = [];
  return {
    address: "me@example.com",
    sent,
    async send(m) {
      if (fail) throw new Error("Gmail send failed (HTTP 500)");
      sent.push(m);
      return { id: `msg-${sent.length}`, threadId: "thread-1" };
    },
  };
}

const DAY = 24 * 60 * 60 * 1000;
// A Wednesday.
const APPLIED = new Date("2026-12-09T15:00:00Z");

describe("contacts on a posting", () => {
  it("finds people first, then team inboxes, with names next to the address, and skips non-contacts", () => {
    expect(contactsInPosting(POSTING_TEXT)).toEqual([
      { name: "Jane Doe", email: "jane.doe@acme.dev", note: expect.stringContaining("Reach Jane"), teamInbox: false },
      { name: null, email: "jobs@acme.dev", note: expect.any(String), teamInbox: true },
    ]);
    expect(contactsInPosting("email me: sam@startup.io (Sam)")[0]).toMatchObject({ name: "Sam", email: "sam@startup.io" });
    expect(contactsInPosting("noreply@acme.dev and no one else")).toEqual([]);
  });

  it("counts weekdays only", () => {
    const friday = new Date("2026-12-11T15:00:00Z");
    expect(addBusinessDays(friday, 1).toISOString()).toBe("2026-12-14T15:00:00.000Z");
    expect(addBusinessDays(APPLIED, 5).toISOString()).toBe("2026-12-16T15:00:00.000Z");
  });
});

describe("follow-through", () => {
  let db: Db;
  let close: () => Promise<void>;
  let postingId: number;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    await seed(db, exampleProfile());
    postingId = await addPosting(db);
  });
  afterEach(() => close());

  async function apply(at = APPLIED) {
    await markApplied(db, postingId, { resumeVersionId: null, answers: [] });
    await db.update(applications).set({ appliedAt: at });
  }

  it("drafts outreach to the person on the posting once you've applied, and only once", async () => {
    await recordOpened(db, postingId, null);
    expect(await draftOutreach(db, postingId)).toBe(false); // only opened, not applied

    await apply();
    expect(await draftOutreach(db, postingId)).toBe(true);
    expect(await draftOutreach(db, postingId)).toBe(false);
    const [d] = await db.select().from(outreachDrafts);
    expect(d).toMatchObject({ kind: "outreach", status: "draft", toEmail: "jane.doe@acme.dev", toName: "Jane Doe", writer: "template.v1" });
    expect(d!.subject).toBe("Senior Backend Engineer application: Sam Example");
    expect(d!.body).toMatch(/^Hi Jane,\n\nI just applied for the Senior Backend Engineer role at Acme/);
    expect(d!.body).toContain('You\'re looking for "We use TypeScript and Postgres." Designs Postgres schemas');
    expect(d!.body).toMatch(/Thanks,\nSam Example\nhttps:\/\/www\.linkedin\.com\/in\/sam-example/);
  });

  it("writes to the team when the posting names no one, and to a contact you add", async () => {
    await db.update(postings).set({ descriptionText: "We use TypeScript and Postgres." });
    await apply();
    await draftOutreach(db, postingId);
    expect((await db.select().from(outreachDrafts))[0]).toMatchObject({ toEmail: null });
    expect((await db.select().from(outreachDrafts))[0]!.body).toMatch(/^Hi Acme team,/);

    await addContact(db, postingId, { name: "Ana Ruiz", email: "Ana@Acme.dev" });
    await expect(addContact(db, postingId, { email: "not an email" })).rejects.toThrow(/isn't an email/);
  });

  it("drafts the first follow-up 5 weekdays after applying, and the second only after you sent the first", async () => {
    await apply();
    expect(await scheduleFollowUps(db, { now: new Date(APPLIED.getTime() + 2 * DAY) })).toEqual({ outreach: 1, followUps: 0 });
    expect(await scheduleFollowUps(db, { now: new Date(APPLIED.getTime() + 6 * DAY) })).toEqual({ outreach: 0, followUps: 0 }); // Tue: 4 weekdays
    const day7 = new Date(APPLIED.getTime() + 7 * DAY);
    expect(await scheduleFollowUps(db, { now: day7 })).toEqual({ outreach: 0, followUps: 1 });

    const far = new Date(APPLIED.getTime() + 30 * DAY);
    expect(await scheduleFollowUps(db, { now: far })).toEqual({ outreach: 0, followUps: 0 }); // first not sent yet

    const sender = fakeSender();
    const outbox = await listOutbox(db, far);
    for (const d of outbox) await sendDraft(db, d.id, sender);
    expect(await scheduleFollowUps(db, { now: far })).toEqual({ outreach: 0, followUps: 1 });

    const second = (await db.select().from(outreachDrafts)).find((d) => d.sequence === 2)!;
    // Replies to the last email you sent: here the first follow-up.
    expect(second.subject).toBe("Re: Following up: Senior Backend Engineer application");
    expect(second.body).toMatch(/^Hi Jane,\n\nOne last note on the Senior Backend Engineer role/);
    expect(await scheduleFollowUps(db, { now: far })).toEqual({ outreach: 0, followUps: 0 });
  });

  it("stops drafting follow-ups when the application is no longer marked applied", async () => {
    await apply();
    await db.update(applications).set({ status: "opened" });
    expect(await scheduleFollowUps(db, { now: new Date(APPLIED.getTime() + 30 * DAY) })).toEqual({ outreach: 0, followUps: 0 });
  });

  it("shows only due drafts in the Outbox, and sends one only to its recipient, in the same thread", async () => {
    await apply();
    await draftOutreach(db, postingId);
    const [draft] = await listOutbox(db);
    expect(await outboxCount(db)).toBe(1);
    expect(draft).toMatchObject({ title: "Senior Backend Engineer", company: "Acme" });

    const sender = fakeSender();
    await updateDraft(db, draft!.id, { toEmail: "", subject: "Hi", body: "Hello" });
    await expect(sendDraft(db, draft!.id, sender)).rejects.toThrow(/who it's to/);
    await expect(updateDraft(db, draft!.id, { toEmail: "nope", subject: "Hi", body: "Hello" })).rejects.toThrow(/isn't an email/);

    await updateDraft(db, draft!.id, { toEmail: "Jane.Doe@acme.dev", subject: "Hi Jane", body: "Hello" });
    await sendDraft(db, draft!.id, sender);
    expect(sender.sent).toEqual([{ to: "jane.doe@acme.dev", subject: "Hi Jane", text: "Hello", threadId: undefined, inReplyTo: null }]);
    expect((await db.select().from(outreachDrafts))[0]).toMatchObject({ status: "sent", sentVia: "gmail", gmailThreadId: "thread-1" });
    await expect(sendDraft(db, draft!.id, sender)).rejects.toThrow(/already sent/);
    expect(await outboxCount(db)).toBe(0);

    // The follow-up goes into the same thread.
    await scheduleFollowUps(db, { now: new Date(APPLIED.getTime() + 8 * DAY) });
    const [followUp] = await listOutbox(db, new Date(APPLIED.getTime() + 8 * DAY));
    await sendDraft(db, followUp!.id, sender);
    expect(sender.sent[1]).toMatchObject({ to: "jane.doe@acme.dev", threadId: "thread-1" });
  });

  it("keeps a draft whose send failed, with the error, and records manual sends and discards", async () => {
    await apply();
    await draftOutreach(db, postingId);
    const [draft] = await listOutbox(db);
    await expect(sendDraft(db, draft!.id, fakeSender(true))).rejects.toThrow(/HTTP 500/);
    expect((await db.select().from(outreachDrafts))[0]).toMatchObject({ status: "draft", error: expect.stringMatching(/HTTP 500/) });

    await markDraftSent(db, draft!.id);
    expect((await db.select().from(outreachDrafts))[0]).toMatchObject({ status: "sent", sentVia: "manual", error: null });
    await expect(discardDraft(db, draft!.id)).rejects.toThrow(/already sent/);
    expect((await db.select().from(events)).map((e) => e.kind)).toEqual(["application_submitted", "draft_created", "draft_sent"]);
  });
});

describe("Gmail draft sender", () => {
  it("sends plain text to the draft's recipient, in the given thread", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body) });
      const body = url === GOOGLE_TOKEN_URL ? { access_token: "at" } : { id: "m1", threadId: "t1" };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const sender = createGmailDraftSender({ clientId: "c", clientSecret: "s", refreshToken: "r", address: "me@example.com" }, fetchFn);
    expect(await sender.send({ to: "jane@acme.dev", subject: "Hi", text: "Hello Jane", threadId: "t0" })).toEqual({ id: "m1", threadId: "t1" });
    expect(calls.map((c) => c.url)).toEqual([GOOGLE_TOKEN_URL, GMAIL_SEND_URL]);
    const payload = JSON.parse(calls[1]!.body) as { raw: string; threadId: string };
    expect(payload.threadId).toBe("t0");
    const mime = Buffer.from(payload.raw, "base64url").toString("utf8");
    expect(mime).toContain("From: me@example.com\r\nTo: jane@acme.dev\r\n");
    expect(mime).toContain("Content-Type: text/plain");
    expect(mime).toContain(Buffer.from("Hello Jane").toString("base64"));
  });
});
