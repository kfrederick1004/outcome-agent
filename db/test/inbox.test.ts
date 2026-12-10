import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GMAIL_MESSAGES_URL,
  GOOGLE_TOKEN_URL,
  INBOX_SETTINGS_KEY,
  ProfileFileSchema,
  applications,
  buildPlainMime,
  createGmailReader,
  events,
  inboxMessages,
  inboxQueries,
  listPipeline,
  listReplies,
  markApplied,
  matchEmail,
  messageText,
  newText,
  outreachDrafts,
  parseAddress,
  parseYamlFile,
  postings,
  rulesClassifier,
  scheduleFollowUps,
  scores,
  seed,
  sendDraft,
  settings,
  sources,
  watchInbox,
  type AppSignals,
  type Db,
  type DraftSender,
  type GmailReader,
  type MessageSummary,
} from "../src/index";
import { createTestDb } from "../src/testing";

const examplePath = fileURLToPath(new URL("../../profile.example.yaml", import.meta.url));
const exampleProfile = () => parseYamlFile(examplePath, readFileSync(examplePath, "utf8"), ProfileFileSchema);

function app(over: Partial<AppSignals> = {}): AppSignals {
  return {
    applicationId: 1,
    status: "applied",
    company: "Acme",
    title: "Engineer",
    threads: new Set(),
    emails: new Set(),
    domains: new Set(),
    ...over,
  };
}
const msg = (from: string, subject = "Hello", threadId = "t-x") => ({ threadId, from: parseAddress(from), subject });

describe("which application an email is about", () => {
  it("matches a thread you started, then a person you wrote to, then the company's domain", () => {
    const a = app({ threads: new Set(["t-1"]), emails: new Set(["jane@acme.dev"]), domains: new Set(["acme.dev"]) });
    const b = app({ applicationId: 2, company: "Beta Labs" });
    expect(matchEmail(msg("Someone <x@elsewhere.com>", "Re: hi", "t-1"), [a, b])).toEqual({ app: a, by: "thread" });
    expect(matchEmail(msg("Jane <jane@acme.dev>"), [a, b])).toEqual({ app: a, by: "sender" });
    expect(matchEmail(msg("Sam <sam@acme.dev>"), [a, b])).toEqual({ app: a, by: "domain" });
    expect(matchEmail(msg("Pat <pat@betalabs.com>"), [a, b])).toEqual({ app: b, by: "domain" });
  });

  it("matches the company by name only from the company itself or its hiring system", () => {
    const a = app({ company: "Speak" });
    expect(matchEmail(msg("Speak Recruiting <no-reply@ashbyhq.com>", "Your application"), [a])?.by).toBe("company");
    expect(matchEmail(msg("Ashby <no-reply@ashbyhq.com>", "Thank you for applying to Speak"), [a])?.by).toBe("company");
    // A newsletter that happens to use the word is not about your application.
    expect(matchEmail(msg("News <hello@newsletter.com>", "Speak up at work"), [a])).toBeNull();
    expect(matchEmail(msg("Friend <pal@gmail.com>", "Speak soon"), [a])).toBeNull();
  });

  it("skips an email that two applications match equally", () => {
    const a = app({ company: "Acme" });
    const b = app({ applicationId: 2, company: "Acme" });
    expect(matchEmail(msg("Acme Hiring <jobs@greenhouse.io>", "Acme"), [a, b])).toBeNull();
  });
});

describe("what kind of email it is", () => {
  const kind = (text: string, subject = "Re: your application") =>
    (rulesClassifier.classify({ subject, text, from: { name: null, email: "x@acme.dev" } }) as { kind: string }).kind;

  it("sorts the common replies", () => {
    expect(kind("Thanks for your interest. Unfortunately, we have decided to move forward with other candidates.")).toBe("rejection");
    expect(kind("We regret to inform you the position has been filled.")).toBe("rejection");
    expect(kind("Thanks for applying! We've received your application and will review it. If it's a fit, we'll reach out about next steps.")).toBe(
      "acknowledgment",
    );
    expect(kind("Would love to chat. Grab a time here: https://calendly.com/jane/30min")).toBe("interview");
    expect(kind("Could you share your availability for a 30 minute call next week?")).toBe("interview");
    expect(kind("Thanks for applying! Are you available for a phone screen on Tuesday?")).toBe("interview");
    expect(kind("Quick question: are you authorized to work in the US?")).toBe("question");
    expect(kind("FYI our office moves next month.")).toBe("other");
  });

  it("reads only the new text, not your quoted email below it", () => {
    const reply = "Sounds good, thanks.\n\nOn Wed, Dec 9, 2026 at 9:00 AM Me <me@example.com> wrote:\n> Would you be available for a call?\n> Thanks";
    expect(newText(reply)).toBe("Sounds good, thanks.");
    expect(kind(reply)).toBe("other");
    expect(newText("Hi\n> quoted\nBye")).toBe("Hi\nBye");
  });

  it("doesn't mistake an apology about timing for a rejection", () => {
    expect(kind("Unfortunately I'm out Monday. Could you do Tuesday instead?")).toBe("question");
  });
});

describe("Gmail searches", () => {
  it("search only for mail about your applications since a date", () => {
    const qs = inboxQueries([app({ emails: new Set(["jane@acme.dev"]), domains: new Set(["acme.dev"]) })], new Date("2026-12-01T00:00:00Z"));
    expect(qs).toEqual([`in:inbox -from:me after:${Date.parse("2026-12-01T00:00:00Z") / 1000} {from:jane@acme.dev from:acme.dev "Acme"}`]);
  });

  it("split a long list over several searches", () => {
    const apps = Array.from({ length: 20 }, (_, i) => app({ applicationId: i + 1, company: `Company ${i}` }));
    expect(inboxQueries(apps, new Date())).toHaveLength(2);
  });
});

describe("Gmail reader", () => {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

  it("pages through a search, reads headers, and prefers the plain-text part", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      if (url === GOOGLE_TOKEN_URL) return Response.json({ access_token: "tok", expires_in: 3600 });
      const u = new URL(url);
      if (u.pathname.endsWith("/messages") && !u.searchParams.get("pageToken"))
        return Response.json({ messages: [{ id: "m1", threadId: "t1" }], nextPageToken: "p2" });
      if (u.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "m2", threadId: "t2" }] });
      if (u.searchParams.get("format") === "metadata")
        return Response.json({
          id: "m1",
          threadId: "t1",
          internalDate: "1765300000000",
          payload: {
            headers: [
              { name: "From", value: '"Doe, Jane" <Jane@Acme.dev>' },
              { name: "Subject", value: "Re: Engineer" },
              { name: "Message-ID", value: "<abc@mail.acme.dev>" },
            ],
          },
        });
      return Response.json({
        id: "m1",
        threadId: "t1",
        payload: {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/html", body: { data: b64("<p>HTML</p>") } },
            { mimeType: "text/plain", body: { data: b64("Plain text\r\nhere") } },
          ],
        },
      });
    };
    const reader = createGmailReader({ clientId: "c", clientSecret: "s", refreshToken: "r", address: "me@example.com" }, fetchFn);
    expect(await reader.search("q", 10)).toEqual([
      { id: "m1", threadId: "t1" },
      { id: "m2", threadId: "t2" },
    ]);
    expect(await reader.summary("m1")).toEqual({
      id: "m1",
      threadId: "t1",
      from: { name: "Doe, Jane", email: "jane@acme.dev" },
      subject: "Re: Engineer",
      messageIdHeader: "<abc@mail.acme.dev>",
      receivedAt: new Date(1765300000000),
    });
    expect(await reader.text("m1")).toBe("Plain text\nhere");
    // One token for the whole pass; only reads, never a write endpoint.
    expect(calls.filter((c) => c === GOOGLE_TOKEN_URL)).toHaveLength(1);
    expect(calls.every((c) => c === GOOGLE_TOKEN_URL || c.startsWith(GMAIL_MESSAGES_URL))).toBe(true);
  });

  it("turns HTML into text when there is no plain part", () => {
    expect(messageText({ mimeType: "text/html", body: { data: b64("<p>Hi&nbsp;there</p><br>Bye") } })).toBe("Hi there\n\nBye");
  });

  it("asks you to sign in again when reading isn't allowed", async () => {
    const fetchFn = async (url: string) =>
      url === GOOGLE_TOKEN_URL
        ? Response.json({ access_token: "tok" })
        : Response.json({ error: { message: "Request had insufficient authentication scopes." } }, { status: 403 });
    const reader = createGmailReader({ clientId: "c", clientSecret: "s", refreshToken: "r", address: "me@example.com" }, fetchFn);
    await expect(reader.search("q", 5)).rejects.toThrow(/pnpm gmail:auth/);
  });
});

describe("replies in a sent email", () => {
  it("say which email they answer", () => {
    const mime = buildPlainMime({ from: "me@example.com", to: "jane@acme.dev", subject: "Re: hi", text: "x", inReplyTo: "<abc@acme.dev>" });
    expect(mime).toContain("In-Reply-To: <abc@acme.dev>\r\nReferences: <abc@acme.dev>");
  });
});

// ---------- the whole pass

type FakeEmail = MessageSummary & { text: string };

function fakeReader(emails: FakeEmail[]): GmailReader & { opened: string[]; queries: string[] } {
  const opened: string[] = [];
  const queries: string[] = [];
  return {
    opened,
    queries,
    async search(q) {
      queries.push(q);
      return emails.map((e) => ({ id: e.id, threadId: e.threadId }));
    },
    async summary(id) {
      const { text: _text, ...s } = emails.find((e) => e.id === id)!;
      return s;
    },
    async text(id) {
      opened.push(id);
      return emails.find((e) => e.id === id)!.text;
    },
  };
}

function fakeSender(): DraftSender & { sent: Parameters<DraftSender["send"]>[0][] } {
  const sent: Parameters<DraftSender["send"]>[0][] = [];
  return {
    address: "me@example.com",
    sent,
    async send(m) {
      sent.push(m);
      return { id: `sent-${sent.length}`, threadId: m.threadId ?? "new-thread" };
    },
  };
}

describe("watchInbox", () => {
  let db: Db;
  let close: () => Promise<void>;
  let postingId: number;
  let applicationId: number;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    await seed(db, exampleProfile());
    const [source] = await db.insert(sources).values({ type: "ashby", name: "acme", config: { board: "acme" } }).returning();
    const [posting] = await db
      .insert(postings)
      .values({
        sourceId: source!.id,
        externalId: "job-1",
        url: "https://jobs.ashbyhq.com/acme/job-1",
        title: "Senior Backend Engineer",
        company: "Acme",
        descriptionText: "We use TypeScript. Questions? Jane Doe <jane@acme.dev>",
        contentHash: "h1",
        raw: {},
      })
      .returning();
    postingId = posting!.id;
    await db.insert(scores).values({
      postingId,
      model: "local:test",
      promptVersion: "ranker.v3",
      profileHash: "p",
      overall: 80,
      subScores: { skills: 80, seniority: 80, domain: 80, location: 80, pay: null },
      reasons: [],
      employmentType: "full_time",
      summary: "Fit.",
    });
    await markApplied(db, postingId, { resumeVersionId: null, answers: [] });
    applicationId = (await db.select().from(applications))[0]!.id;
    // You sent the outreach, and a follow-up is already waiting in the Outbox.
    await db.insert(outreachDrafts).values([
      { applicationId, kind: "outreach", sequence: 0, toEmail: "jane@acme.dev", subject: "Engineer role", body: "Hi", writer: "template.v1", status: "sent", sentAt: new Date(), gmailThreadId: "t-out" },
      { applicationId, kind: "follow_up", sequence: 1, toEmail: "jane@acme.dev", subject: "Re: Engineer role", body: "Nudge", writer: "template.v1" },
    ]);
  });
  afterEach(() => close());

  const at = (d: number) => new Date(Date.UTC(2026, 11, d, 15));
  const emails: FakeEmail[] = [
    {
      id: "ack",
      threadId: "t-ack",
      from: { name: "Acme Hiring", email: "no-reply@ashbyhq.com" },
      subject: "Thank you for applying to Acme",
      messageIdHeader: "<ack@ashby>",
      receivedAt: at(9),
      text: "Thanks for applying! We've received your application.",
    },
    {
      id: "news",
      threadId: "t-news",
      from: { name: "Weekly", email: "hi@news.example" },
      subject: "This week in tech",
      messageIdHeader: null,
      receivedAt: at(10),
      text: "Lots of news.",
    },
    {
      id: "jane",
      threadId: "t-out",
      from: { name: "Jane Doe", email: "jane@acme.dev" },
      subject: "Re: Engineer role",
      messageIdHeader: "<jane-1@acme.dev>",
      receivedAt: at(11),
      text: "Hi! Would you be available for a call next week?\n\nOn Wed, Dec 9, 2026 Me <me@example.com> wrote:\n> Hi",
    },
  ];

  it("records replies, moves the application, stops follow-ups and drafts an answer", async () => {
    const reader = fakeReader(emails);
    const stats = await watchInbox(db, reader, { now: at(11) });
    expect(stats).toMatchObject({ matched: 2, byKind: { acknowledgment: 1, interview: 1 }, drafted: 1, statusChanges: 1 });

    // The newsletter was never opened, and isn't stored.
    expect(reader.opened.sort()).toEqual(["ack", "jane"]);
    expect((await db.select().from(inboxMessages)).map((m) => m.gmailMessageId).sort()).toEqual(["ack", "jane"]);
    expect(reader.queries[0]).toContain("from:jane@acme.dev");

    const [a] = await db.select().from(applications);
    expect(a!.status).toBe("interviewing");

    const drafts = await db.select().from(outreachDrafts).where(eq(outreachDrafts.applicationId, applicationId));
    expect(drafts.find((d) => d.kind === "follow_up")!.status).toBe("discarded");
    const reply = drafts.find((d) => d.kind === "reply")!;
    expect(reply).toMatchObject({ toEmail: "jane@acme.dev", subject: "Re: Engineer role", gmailThreadId: "t-out", inReplyTo: "<jane-1@acme.dev>", status: "draft" });
    expect(reply.body).toMatch(/^Hi Jane,/);
    expect(reply.body).toContain("[[");

    const kinds = (await db.select().from(events)).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["reply_received", "status_changed", "draft_discarded", "draft_created"]));
    expect((await db.select().from(settings).where(eq(settings.key, INBOX_SETTINGS_KEY)))[0]!.value).toEqual({ through: at(11).toISOString() });

    const replies = await listReplies(db);
    expect(replies[0]).toMatchObject({ kind: "interview", company: "Acme", draftId: reply.id });
    expect((await listPipeline(db))[0]).toMatchObject({ status: "interviewing", emailsSent: 1, lastReply: { kind: "interview" } });
  });

  it("doesn't record the same email twice", async () => {
    await watchInbox(db, fakeReader(emails), { now: at(11) });
    const again = fakeReader(emails);
    expect(await watchInbox(db, again, { now: at(12) })).toMatchObject({ matched: 0, looked: 1 });
    expect(again.opened).toEqual([]);
    expect(await db.select().from(inboxMessages)).toHaveLength(2);
  });

  it("sends no more follow-ups once a person has answered", async () => {
    await watchInbox(db, fakeReader(emails.slice(2)), { now: at(11) });
    await db.update(applications).set({ status: "applied" }); // even if you move it back by hand
    const later = new Date(Date.UTC(2027, 0, 30));
    expect(await scheduleFollowUps(db, { now: later })).toEqual({ outreach: 0, followUps: 0 });
  });

  it("keeps follow-ups going after only an automatic 'we received it'", async () => {
    await watchInbox(db, fakeReader(emails.slice(0, 1)), { now: at(9) });
    const drafts = await db.select().from(outreachDrafts).where(eq(outreachDrafts.kind, "follow_up"));
    expect(drafts[0]!.status).toBe("draft");
    expect((await db.select().from(applications))[0]!.status).toBe("applied");
  });

  it("marks a rejection and drafts nothing", async () => {
    const no: FakeEmail = { ...emails[2]!, id: "no", text: "Thanks for your time. Unfortunately, we've decided to move forward with other candidates." };
    expect(await watchInbox(db, fakeReader([no]), { now: at(11) })).toMatchObject({ byKind: { rejection: 1 }, drafted: 0 });
    expect((await db.select().from(applications))[0]!.status).toBe("rejected");
  });

  it("does nothing, and reads nothing, before you've applied anywhere", async () => {
    await db.delete(applications);
    const reader = fakeReader(emails);
    expect(await watchInbox(db, reader)).toEqual({ skipped: "no applications yet" });
    expect(reader.queries).toEqual([]);
  });

  it("sends a reply in its thread, but not while it still has a [[…]] to fill in", async () => {
    await watchInbox(db, fakeReader(emails), { now: at(11) });
    const [reply] = await db.select().from(outreachDrafts).where(eq(outreachDrafts.kind, "reply"));
    const sender = fakeSender();
    await expect(sendDraft(db, reply!.id, sender)).rejects.toThrow(/Fill in/);
    await db.update(outreachDrafts).set({ body: "Hi Jane, Tuesday 2pm CT works." }).where(eq(outreachDrafts.id, reply!.id));
    await sendDraft(db, reply!.id, sender);
    expect(sender.sent[0]).toMatchObject({ to: "jane@acme.dev", threadId: "t-out", inReplyTo: "<jane-1@acme.dev>" });
  });
});
