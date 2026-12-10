import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { evidencePairs, getMatch, quotedEnd, sentence, type MatchDetail } from "./apply";
import type { Db } from "./client";
import type { DraftSender } from "./gmail";
import { hasHumanReply, PLACEHOLDER } from "./inbox";
import { applications, contacts, events, outreachDrafts, postings, type DraftKind } from "./schema";

/**
 * Follow-through after you apply: outreach to a contact named on the posting, then up to two
 * follow-ups if nothing has happened. Everything is a draft in your Outbox; an email is sent
 * only when you click Send on it there (see CLAUDE.md).
 */

// ---------- contacts

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Addresses that are never a person to write to about a role. */
const NOT_A_CONTACT =
  /^(no-?reply|do-?not-?reply|privacy|legal|security|abuse|support|help|accommodations?|accessibility|benefits|dpo|gdpr|unsubscribe|press|media|billing|sales|info)@/i;
/** Team inboxes: fine to write to, but not a person. */
const TEAM_INBOX = /^(jobs|careers|hiring|recruiting|recruitment|talent|apply|hr|people|work|join|team)@/i;
/** "Jane Doe <jane@acme.com>", "Jane Doe (jane@acme.com)", "jane@acme.com (Jane)". */
const NAME_BEFORE = /([A-Z][a-z]+(?: [A-Z][a-z'-]+){0,2})\s*[<(]\s*$/;
const NAME_AFTER = /^\s*[(]\s*([A-Z][a-z]+(?: [A-Z][a-z'-]+){0,2})\s*[)]/;

export type FoundContact = { name: string | null; email: string; note: string; teamInbox: boolean };

/** Email addresses written in the posting, with a name when one sits right next to it. */
export function contactsInPosting(text: string): FoundContact[] {
  const found = new Map<string, FoundContact>();
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(EMAIL)) {
      const email = m[0].replace(/\.$/, "").toLowerCase();
      if (NOT_A_CONTACT.test(email) || found.has(email)) continue;
      const before = line
        .slice(0, m.index)
        .match(NAME_BEFORE)?.[1]
        ?.replace(/^(?:(?:Reach|Contact|Email|E-mail|Ping|Message|Ask|Write|Questions|Send|To|Or|And|Please|Hiring Manager|Recruiter)\s+)+/, "");
      const after = line.slice(m.index! + m[0].length).match(NAME_AFTER)?.[1];
      found.set(email, {
        name: before ?? after ?? null,
        email,
        note: line.trim().slice(0, 160),
        teamInbox: TEAM_INBOX.test(email),
      });
    }
  }
  // People first, then team inboxes.
  return [...found.values()].sort((a, b) => Number(a.teamInbox) - Number(b.teamInbox));
}

/** LinkedIn people searches for you to open yourself. The agent never reads LinkedIn. */
export function linkedinSearches(company: string): { label: string; url: string }[] {
  const search = (q: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
  return [
    { label: `Recruiters at ${company}`, url: search(`${company} recruiter`) },
    { label: `Engineering managers at ${company}`, url: search(`${company} engineering manager`) },
  ];
}

/** Saves the posting's contacts (idempotent) and returns every contact for it, people first. */
export async function refreshContacts(db: Db, postingId: number) {
  const [posting] = await db.select({ text: postings.descriptionText }).from(postings).where(eq(postings.id, postingId));
  if (!posting) return [];
  for (const c of contactsInPosting(posting.text)) {
    await db
      .insert(contacts)
      .values({ postingId, name: c.name, email: c.email, note: c.note, source: "posting" })
      .onConflictDoNothing();
  }
  return listContacts(db, postingId);
}

export async function listContacts(db: Db, postingId: number) {
  const rows = await db.select().from(contacts).where(eq(contacts.postingId, postingId)).orderBy(asc(contacts.id));
  const person = (c: (typeof rows)[number]) => !!c.email && !TEAM_INBOX.test(c.email);
  return rows.sort((a, b) => Number(person(b)) - Number(person(a)) || Number(b.source === "manual") - Number(a.source === "manual"));
}

const EMAIL_ONLY = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export const isEmail = (s: string) => EMAIL_ONLY.test(s.trim());

export async function addContact(db: Db, postingId: number, c: { name?: string | null; email: string; note?: string | null }) {
  const email = c.email.trim().toLowerCase();
  if (!isEmail(email)) throw new Error(`"${c.email}" isn't an email address`);
  await db
    .insert(contacts)
    .values({ postingId, name: c.name?.trim() || null, email, note: c.note?.trim() || null, source: "manual" })
    .onConflictDoUpdate({ target: [contacts.postingId, contacts.email], set: { name: c.name?.trim() || null, source: "manual" } });
}

// ---------- writing

export type DraftContext = {
  match: MatchDetail;
  appliedAt: Date | null;
  to: { name: string | null; email: string | null } | null;
  /** The last email you sent about this application, for "Re:" and threading. */
  previous: { subject: string; sentAt: Date | null } | null;
};
export type Written = { subject: string; body: string };
/** Writes drafts. The template writer is free; a Claude writer can replace it with the same shape. */
export type DraftWriter = {
  name: string;
  outreach(ctx: DraftContext): Written;
  followUp(ctx: DraftContext, sequence: 1 | 2): Written;
};

const firstName = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] ?? null;
const day = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

export const templateWriter: DraftWriter = {
  name: "template.v1",
  outreach({ match, to }) {
    const { title, company } = match.posting;
    const me = match.applicant;
    const pairs = evidencePairs(match).slice(0, 2);
    return {
      subject: me?.name ? `${title} application: ${me.name}` : `${title} application`,
      body: [
        `Hi ${firstName(to?.name) ?? `${company} team`},`,
        "",
        `I just applied for the ${title} role at ${company} and wanted to reach out directly.`,
        "",
        ...(pairs.length
          ? pairs.map((p) => `You're looking for ${quotedEnd(p.quote)} ${sentence(p.facts[0]!)}`)
          : ["My background lines up well with what the role asks for."]),
        "",
        `I'd love to talk about how I could help ${company}. My resume is with the application, and I'm happy to send anything else that's useful.`,
        "",
        "Thanks,",
        ...signature(match),
      ].join("\n"),
    };
  },
  followUp({ match, to, appliedAt, previous }, sequence) {
    const { title, company } = match.posting;
    const greeting = `Hi ${firstName(to?.name) ?? `${company} team`},`;
    const subject = previous ? `Re: ${previous.subject.replace(/^Re:\s*/i, "")}` : `Following up: ${title} application`;
    const pair = evidencePairs(match)[0];
    const body =
      sequence === 1
        ? [
            greeting,
            "",
            `I'm following up on my application for the ${title} role${appliedAt ? `, which I sent on ${day(appliedAt)}` : ""}. I'm still very interested` +
              (pair ? `: you're looking for ${quotedEnd(pair.quote)} ${sentence(pair.facts[0]!)}` : "."),
            "",
            "Would you have 15 minutes to talk in the next week or two?",
            "",
            "Thanks,",
            ...signature(match),
          ]
        : [
            greeting,
            "",
            `One last note on the ${title} role: I'm still interested and happy to talk whenever suits you. If it's been filled or isn't a fit, no problem at all, and thank you for considering me.`,
            "",
            "Best,",
            ...signature(match),
          ];
    return { subject, body: body.join("\n") };
  },
};

function signature(match: MatchDetail): string[] {
  const me = match.applicant;
  return [me?.name, me?.linkedin, me?.phone].filter((x): x is string => !!x);
}

// ---------- scheduling

/** `days` weekdays after `from` (Saturdays and Sundays skipped), same time of day. */
export function addBusinessDays(from: Date, days: number): Date {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}

/** Follow-ups: the first 5 weekdays after you apply, the second 7 weekdays after that, if you sent the first. */
export const FOLLOW_UPS: { sequence: 1 | 2; afterBusinessDays: number }[] = [
  { sequence: 1, afterBusinessDays: 5 },
  { sequence: 2, afterBusinessDays: 12 },
];

async function createDraft(
  db: Db,
  app: { id: number },
  kind: DraftKind,
  sequence: number,
  to: { name: string | null; email: string | null } | null,
  written: Written,
  writer: string,
  dueAt: Date,
): Promise<boolean> {
  const [row] = await db
    .insert(outreachDrafts)
    .values({
      applicationId: app.id,
      kind,
      sequence,
      toEmail: to?.email ?? null,
      toName: to?.name ?? null,
      subject: written.subject,
      body: written.body,
      writer,
      dueAt,
    })
    .onConflictDoNothing()
    .returning({ id: outreachDrafts.id });
  if (row) await db.insert(events).values({ applicationId: app.id, kind: "draft_created", detail: { draftId: row.id, kind, sequence } });
  return !!row;
}

async function bestContact(db: Db, postingId: number) {
  const [c] = await refreshContacts(db, postingId);
  return c ? { name: c.name, email: c.email } : null;
}

/** Drafts the outreach email for an application you marked applied. Does nothing if one exists. */
export async function draftOutreach(db: Db, postingId: number, opts: { writer?: DraftWriter; now?: Date } = {}): Promise<boolean> {
  const writer = opts.writer ?? templateWriter;
  const [app] = await db.select().from(applications).where(eq(applications.postingId, postingId));
  if (!app || app.status !== "applied") return false;
  const match = await getMatch(db, postingId);
  if (!match) return false;
  const to = await bestContact(db, postingId);
  const written = writer.outreach({ match, appliedAt: app.appliedAt, to, previous: null });
  return createDraft(db, app, "outreach", 0, to, written, writer.name, opts.now ?? new Date());
}

/**
 * The daily follow-through step: makes sure every applied application has its outreach draft,
 * and drafts each follow-up once it's due. The second follow-up only comes after you sent the first.
 */
export async function scheduleFollowUps(
  db: Db,
  opts: { writer?: DraftWriter; now?: Date } = {},
): Promise<{ outreach: number; followUps: number }> {
  const writer = opts.writer ?? templateWriter;
  const now = opts.now ?? new Date();
  const apps = await db.select().from(applications).where(eq(applications.status, "applied"));
  const stats = { outreach: 0, followUps: 0 };
  for (const app of apps) {
    if (await draftOutreach(db, app.postingId, { writer, now })) stats.outreach++;
    if (!app.appliedAt) continue;
    if (await hasHumanReply(db, app.id)) continue; // they answered: no more nudges
    const drafts = await db.select().from(outreachDrafts).where(eq(outreachDrafts.applicationId, app.id));
    const sent = drafts.filter((d) => d.status === "sent").sort((a, b) => a.sentAt!.getTime() - b.sentAt!.getTime());
    const lastSent = sent.at(-1) ?? null;
    for (const f of FOLLOW_UPS) {
      if (drafts.some((d) => d.kind === "follow_up" && d.sequence === f.sequence)) continue;
      if (addBusinessDays(app.appliedAt, f.afterBusinessDays) > now) continue;
      if (f.sequence === 2 && !sent.some((d) => d.kind === "follow_up" && d.sequence === 1)) continue;
      const match = await getMatch(db, app.postingId);
      if (!match) continue;
      // Write to whoever you last wrote to; else the best contact on the posting.
      const to = lastSent?.toEmail ? { name: lastSent.toName, email: lastSent.toEmail } : await bestContact(db, app.postingId);
      const written = writer.followUp(
        { match, appliedAt: app.appliedAt, to, previous: lastSent ? { subject: lastSent.subject, sentAt: lastSent.sentAt } : null },
        f.sequence,
      );
      if (await createDraft(db, app, "follow_up", f.sequence, to, written, writer.name, now)) stats.followUps++;
      break; // at most one new follow-up per application per run
    }
  }
  return stats;
}

// ---------- outbox

export type OutboxItem = typeof outreachDrafts.$inferSelect & {
  postingId: number;
  title: string;
  company: string;
};

/** Drafts waiting for you: due now or earlier, oldest first. */
export async function listOutbox(db: Db, now = new Date()): Promise<OutboxItem[]> {
  const rows = await db
    .select({ draft: outreachDrafts, postingId: postings.id, title: postings.title, company: postings.company })
    .from(outreachDrafts)
    .innerJoin(applications, eq(outreachDrafts.applicationId, applications.id))
    .innerJoin(postings, eq(applications.postingId, postings.id))
    .where(and(eq(outreachDrafts.status, "draft"), lte(outreachDrafts.dueAt, now)))
    .orderBy(asc(outreachDrafts.dueAt), asc(outreachDrafts.id));
  return rows.map((r) => ({ ...r.draft, postingId: r.postingId, title: r.title, company: r.company }));
}

export async function outboxCount(db: Db, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outreachDrafts)
    .where(and(eq(outreachDrafts.status, "draft"), lte(outreachDrafts.dueAt, now)));
  return row?.n ?? 0;
}

async function openDraft(db: Db, id: number) {
  const [d] = await db.select().from(outreachDrafts).where(eq(outreachDrafts.id, id));
  if (!d) throw new Error("That draft no longer exists.");
  if (d.status !== "draft") throw new Error(`That email was already ${d.status}.`);
  return d;
}

export async function updateDraft(db: Db, id: number, edit: { toEmail: string | null; subject: string; body: string }) {
  await openDraft(db, id);
  const to = edit.toEmail?.trim() || null;
  if (to && !isEmail(to)) throw new Error(`"${to}" isn't an email address`);
  await db
    .update(outreachDrafts)
    .set({ toEmail: to?.toLowerCase() ?? null, subject: edit.subject.trim(), body: edit.body, updatedAt: sql`now()` })
    .where(eq(outreachDrafts.id, id));
}

/**
 * Sends one draft through Gmail. Called only from the Outbox's Send button, for the draft you
 * clicked. Keeps it in the same Gmail thread as the last email you sent for this application.
 */
export async function sendDraft(db: Db, id: number, sender: DraftSender): Promise<void> {
  const d = await openDraft(db, id);
  if (!d.toEmail || !isEmail(d.toEmail)) throw new Error("Add who it's to first.");
  if (PLACEHOLDER.test(d.body) || PLACEHOLDER.test(d.subject)) throw new Error("Fill in the [[…]] part first.");
  const [previous] = await db
    .select({ threadId: outreachDrafts.gmailThreadId })
    .from(outreachDrafts)
    .where(and(eq(outreachDrafts.applicationId, d.applicationId), eq(outreachDrafts.status, "sent"), eq(outreachDrafts.toEmail, d.toEmail)))
    .orderBy(asc(outreachDrafts.sentAt));
  try {
    // A reply already knows its thread; anything else follows the last email you sent this person.
    const sent = await sender.send({
      to: d.toEmail,
      subject: d.subject,
      text: d.body,
      threadId: d.gmailThreadId ?? previous?.threadId,
      inReplyTo: d.inReplyTo,
    });
    await db
      .update(outreachDrafts)
      .set({ status: "sent", sentAt: sql`now()`, sentVia: "gmail", gmailMessageId: sent.id, gmailThreadId: sent.threadId, error: null, updatedAt: sql`now()` })
      .where(eq(outreachDrafts.id, id));
    await db.insert(events).values({ applicationId: d.applicationId, kind: "draft_sent", detail: { draftId: id, via: "gmail", to: d.toEmail } });
  } catch (err) {
    await db.update(outreachDrafts).set({ error: (err as Error).message, updatedAt: sql`now()` }).where(eq(outreachDrafts.id, id));
    throw err;
  }
}

/** You sent it yourself (from the Gmail compose window): record it so follow-ups know. */
export async function markDraftSent(db: Db, id: number): Promise<void> {
  const d = await openDraft(db, id);
  await db
    .update(outreachDrafts)
    .set({ status: "sent", sentAt: sql`now()`, sentVia: "manual", error: null, updatedAt: sql`now()` })
    .where(eq(outreachDrafts.id, id));
  await db.insert(events).values({ applicationId: d.applicationId, kind: "draft_sent", detail: { draftId: id, via: "manual", to: d.toEmail } });
}

export async function discardDraft(db: Db, id: number): Promise<void> {
  const d = await openDraft(db, id);
  await db.update(outreachDrafts).set({ status: "discarded", updatedAt: sql`now()` }).where(eq(outreachDrafts.id, id));
  await db.insert(events).values({ applicationId: d.applicationId, kind: "draft_discarded", detail: { draftId: id } });
}

/** Drafts and sent emails for one application, for the match page. */
export async function draftsForPosting(db: Db, postingId: number) {
  const [app] = await db.select({ id: applications.id }).from(applications).where(eq(applications.postingId, postingId));
  if (!app) return [];
  return db.select().from(outreachDrafts).where(inArray(outreachDrafts.applicationId, [app.id])).orderBy(asc(outreachDrafts.id));
}

/** "Outreach", "Follow-up 2" or "Reply", for lists. */
export function draftLabel(d: { kind: DraftKind; sequence: number }): string {
  return d.kind === "outreach" ? "Outreach" : d.kind === "reply" ? "Reply" : `Follow-up ${d.sequence}`;
}
