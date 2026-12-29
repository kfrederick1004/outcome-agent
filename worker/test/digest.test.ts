import { readFileSync } from "node:fs";
import { ProfileFileSchema, SourcesFileSchema, digests, parseYamlFile, seed, type Db } from "@outcome/db";
import { createTestDb } from "@outcome/db/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newMatches, renderDigest, sendDigest } from "../src/digest";
import {
  GMAIL_SEND_URL,
  GOOGLE_TOKEN_URL,
  buildMime,
  createGmailSelfMailer,
  emailFromIdToken,
  readGmailEnv,
  type SelfMailer,
} from "@outcome/db";
import { runWorker } from "../src/run";
import { DEFAULT_SCORING_CONFIG } from "../src/scoring/score";
import { fakeEmbedder, fakeFetch, fixturePath, greenhouseFixture } from "./helpers";

const ME = "me@example.com";

function fakeMailer(fail = false): SelfMailer & { sent: { subject: string; text: string; html: string }[] } {
  const sent: { subject: string; text: string; html: string }[] = [];
  return {
    address: ME,
    sent,
    async sendToSelf(m) {
      if (fail) throw new Error("Gmail send failed (HTTP 500): backend error");
      sent.push(m);
      return { id: `msg-${sent.length}` };
    },
  };
}

describe("Gmail", () => {
  it("reads settings from .env and names the missing ones", () => {
    expect(readGmailEnv({ GMAIL_CLIENT_ID: "id", GMAIL_CLIENT_SECRET: " " })).toEqual({
      ok: false,
      missing: ["GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "GMAIL_ADDRESS"],
    });
    expect(
      readGmailEnv({ GMAIL_CLIENT_ID: "id", GMAIL_CLIENT_SECRET: "s", GMAIL_REFRESH_TOKEN: "r", GMAIL_ADDRESS: ME }),
    ).toMatchObject({ ok: true, value: { address: ME } });
  });

  it("reads the address from a Google ID token", () => {
    const token = ["h", Buffer.from(JSON.stringify({ email: ME })).toString("base64url"), "sig"].join(".");
    expect(emailFromIdToken(token)).toBe(ME);
    expect(emailFromIdToken("garbage")).toBeNull();
  });

  it("builds a text-and-HTML message, encoding a non-ASCII subject", () => {
    const mime = buildMime({ from: ME, to: ME, subject: "3 new matches · top 78", text: "hi", html: "<p>hi</p>" });
    expect(mime).toMatch(/^From: me@example\.com\r\nTo: me@example\.com\r\nSubject: =\?UTF-8\?B\?/);
    expect(mime).toContain("Content-Type: multipart/alternative");
    expect(mime).toContain(Buffer.from("<p>hi</p>").toString("base64"));
  });

  it("refreshes a token, then sends to your own address and nowhere else", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const body = url === GOOGLE_TOKEN_URL ? { access_token: "at", expires_in: 3600 } : { id: "gmail-123" };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const mailer = createGmailSelfMailer({ clientId: "id", clientSecret: "s", refreshToken: "r", address: ME }, fetchFn);
    expect(await mailer.sendToSelf({ subject: "Hello", text: "t", html: "<p>h</p>" })).toEqual({ id: "gmail-123" });

    expect(calls.map((c) => c.url)).toEqual([GOOGLE_TOKEN_URL, GMAIL_SEND_URL]);
    expect(String(calls[0]!.init!.body)).toContain("grant_type=refresh_token");
    const raw = JSON.parse(String(calls[1]!.init!.body)).raw as string;
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    expect(mime).toContain(`To: ${ME}\r\n`);
    expect(mime.match(/^To: /gm)).toHaveLength(1);
    expect(mime).not.toMatch(/^(Cc|Bcc): /m);
  });

  it("says to sign in again when the refresh token is revoked", async () => {
    const fetchFn = fakeFetch({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
    const mailer = createGmailSelfMailer({ clientId: "id", clientSecret: "s", refreshToken: "r", address: ME }, fetchFn);
    await expect(mailer.sendToSelf({ subject: "x", text: "x", html: "x" })).rejects.toThrow(/pnpm gmail:auth/);
  });
});

describe("digest", () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    const path = fixturePath("../profile.example.yaml");
    const profile = parseYamlFile(path, readFileSync(path, "utf8"), ProfileFileSchema);
    await seed(db, profile, SourcesFileSchema.parse({ sources: [{ type: "greenhouse", name: "anthropic", board_token: "anthropic" }] }));
    await runWorker({
      db,
      fetchFn: fakeFetch(greenhouseFixture()),
      embedder: fakeEmbedder(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 1,
      maxToScore: 0,
    });
  });
  afterEach(() => close());

  it("sends each match once: the next digest only has postings you haven't been sent", async () => {
    const mailer = fakeMailer();
    const first = await sendDigest(db, { runId: 1, mailer, threshold: 0 });
    expect(first).toMatchObject({ status: "sent", matches: 6, included: 6, recipient: ME });
    expect(mailer.sent[0]!.subject).toMatch(/^Outcome Agent: 6 new matches · top \d+: /);

    const second = await sendDigest(db, { runId: 1, mailer, threshold: 0 });
    expect(second).toMatchObject({ status: "sent", matches: 0, included: 0 });
    expect(mailer.sent[1]!.subject).toBe("Outcome Agent: no new matches today");
    expect(await newMatches(db, 0)).toEqual([]);
  });

  it("leaves out postings below the threshold", async () => {
    const all = await newMatches(db, 0);
    const cut = all[1]!.score.overall;
    expect((await newMatches(db, cut)).every((m) => m.score.overall >= cut)).toBe(true);
    expect(await newMatches(db, 101)).toEqual([]);
  });

  it("records a failed send without counting its postings as sent", async () => {
    const failed = await sendDigest(db, { runId: 1, mailer: fakeMailer(true), threshold: 0 });
    expect(failed).toMatchObject({ status: "failed", error: expect.stringMatching(/HTTP 500/) });
    expect((await db.select().from(digests))[0]).toMatchObject({ status: "failed", recipient: ME });
    expect(await newMatches(db, 0)).toHaveLength(6);
  });

  it("renders each match with score, link, reasons and a note about problems, escaping HTML", async () => {
    const items = await newMatches(db, 0);
    items[0]!.title = "Engineer <script>";
    const email = renderDigest({ items: items.slice(0, 2), total: 5, threshold: 60, problems: ["couldn't fetch acme: HTTP 503"] });
    expect(email.text).toContain(items[0]!.url);
    expect(email.text).toContain("3 more matched but ranked below these");
    expect(email.text).toContain("Note: couldn't fetch acme: HTTP 503");
    expect(email.html).toContain("Engineer &lt;script&gt;");
    expect(email.html).not.toContain("<script>");
    expect(email.text).toContain("Nothing has been sent or applied for.");
  });

  it("puts emails waiting in your Outbox at the top, and in the subject", async () => {
    const items = await newMatches(db, 0);
    const outbox = [
      { id: 1, kind: "follow_up", sequence: 1, toEmail: "jane@acme.dev", title: "Backend Engineer", company: "Acme" },
      { id: 2, kind: "outreach", sequence: 0, toEmail: null, title: "AI Engineer", company: "Beta" },
    ] as unknown as Parameters<typeof renderDigest>[0]["outbox"];
    const email = renderDigest({ items: items.slice(0, 1), total: 1, threshold: 60, outbox });
    expect(email.subject).toMatch(/^Outcome Agent: 2 emails to send · 1 new match · top /);
    expect(email.text.split("\n").slice(0, 3)).toEqual([
      "2 emails ready for you to review and send: http://localhost:3000/outbox",
      "  - Follow-up 1: Backend Engineer at Acme (to jane@acme.dev)",
      "  - Outreach: AI Engineer at Beta (needs a recipient)",
    ]);
    expect(email.html).toContain('<a href="http://localhost:3000/outbox">Review in your Outbox</a>');
    expect(renderDigest({ items: [], total: 0, threshold: 60, outbox }).subject).toBe("Outcome Agent: 2 emails to send · no new matches");
  });

  it("puts replies about your applications first: what came in and what to do", () => {
    const reply = (over: object) => ({ id: 1, fromName: "Jane Doe", fromEmail: "jane@acme.dev", title: "Engineer", company: "Acme", draftId: null, ...over });
    const replies = [
      reply({ kind: "interview", draftId: 7 }),
      reply({ kind: "interview", fromName: null, fromEmail: "no-reply@ashbyhq.com", company: "Beta" }),
      reply({ kind: "rejection", company: "Gamma" }),
      reply({ kind: "acknowledgment", fromName: "Delta Hiring", company: "Delta" }),
    ] as unknown as Parameters<typeof renderDigest>[0]["replies"];
    const outbox = [{ id: 7, kind: "reply", sequence: 1, toEmail: "jane@acme.dev", title: "Engineer", company: "Acme" }] as unknown as Parameters<
      typeof renderDigest
    >[0]["outbox"];
    const email = renderDigest({ items: [], total: 0, threshold: 60, replies, outbox });
    expect(email.subject).toBe("Outcome Agent: 2 interview requests · 1 rejection · 1 email to send · no new matches");
    expect(email.text.split("\n").slice(0, 5)).toEqual([
      "Replies about your applications (http://localhost:3000/pipeline):",
      "  - Interview request from Jane Doe: Engineer at Acme. Reply drafted in your Outbox.",
      "  - Interview request from no-reply@ashbyhq.com: Engineer at Beta. Answer it from the email itself: it came from a no-reply address.",
      "  - Rejection from Jane Doe: Engineer at Gamma. Moved to Closed; follow-ups stopped.",
      "  - Application received from Delta Hiring: Engineer at Delta.",
    ]);
    expect(email.text).toContain("  - Reply: Engineer at Acme (to jane@acme.dev)");
    expect(email.html).toContain("Open your pipeline");
  });

  it("runs as the last step of a worker run and marks the run partial when sending fails", async () => {
    const ok = await runWorker({
      db,
      fetchFn: fakeFetch(greenhouseFixture()),
      embedder: fakeEmbedder(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 1,
      maxToScore: 0,
      digest: { mailer: fakeMailer(), threshold: 0 },
    });
    expect(ok.status).toBe("succeeded");
    expect(ok.stats.digest).toMatchObject({ status: "sent", matches: 6 });

    const bad = await runWorker({
      db,
      fetchFn: fakeFetch(greenhouseFixture()),
      embedder: fakeEmbedder(),
      scoring: DEFAULT_SCORING_CONFIG,
      concurrency: 1,
      maxToScore: 0,
      digest: { mailer: fakeMailer(true), threshold: 0 },
    });
    expect(bad.status).toBe("partial");
    expect(bad.stats.digest).toMatchObject({ status: "failed" });
  });
});
