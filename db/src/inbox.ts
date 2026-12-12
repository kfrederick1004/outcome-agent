import { and, asc, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { getMatch, type MatchDetail } from "./apply";
import type { Db } from "./client";
import type { GmailReader, MessageSummary } from "./gmail";
import { applications, contacts, events, inboxMessages, outreachDrafts, postings, settings, type ApplicationStatus, type ReplyKind } from "./schema";

/**
 * The inbox watcher. Once a day it looks in your Gmail for replies about your applications, sorts
 * each one (interview, question, rejection, acknowledgment), moves the application along, stops
 * follow-ups once a person has answered, and drafts a reply for your Outbox. It only reads: it never
 * sends, deletes, labels or marks anything in Gmail, and it stores only emails it could tie to one
 * of your applications. Everything else in your inbox is never opened.
 */

// ---------- which application an email is about

export type AppSignals = {
  applicationId: number;
  status: ApplicationStatus;
  company: string;
  title: string;
  /** Gmail threads of emails you sent for this application. */
  threads: Set<string>;
  /** Addresses you wrote to, and contacts on the posting. */
  emails: Set<string>;
  /** Their domains, except free mail. */
  domains: Set<string>;
};

export type MatchedBy = "thread" | "sender" | "domain" | "company";

const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "live.com"]);
/** Applicant tracking systems that email on a company's behalf. */
const ATS_DOMAINS = ["greenhouse.io", "greenhouse-mail.io", "ashbyhq.com", "lever.co", "hire.lever.co", "workablemail.com", "workable.com", "smartrecruiters.com", "bamboohr.com", "rippling.com", "myworkday.com", "jobvite.com", "breezy.hr", "recruitee.com", "teamtailor.com", "dover.com", "gem.com", "goodtime.io"];

const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";
const isAtsDomain = (d: string) => ATS_DOMAINS.some((a) => d === a || d.endsWith(`.${a}`));

/** Lowercase words of a company name, without "Inc", "Labs" and the like. */
function companyWords(company: string): string[] {
  return company
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["inc", "llc", "ltd", "co", "corp", "corporation", "the", "gmbh"].includes(w));
}

/** True when the company's full name appears in `text` as whole words. Names under 3 letters never match. */
export function mentionsCompany(text: string, company: string): boolean {
  const words = companyWords(company);
  const name = words.join(" ");
  if (name.replace(/ /g, "").length < 3) return false;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s-]*");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
}

/** acme.com, mail.acme.com, acme.io for "Acme"; scale.com or scaleai.com for "Scale AI". */
function domainIsCompany(domain: string, company: string): boolean {
  const words = companyWords(company);
  const labels = domain.split(".").slice(0, -1); // drop the TLD
  const candidates = new Set([words.join(""), words.join("-"), ...(words[0] && words[0].length >= 4 ? [words[0]] : [])]);
  return labels.some((l) => candidates.has(l));
}

/**
 * The application an email is about, and how we know. Stronger proof wins: the email is in a thread
 * you started, then it is from someone you wrote to or a contact on the posting, then from the
 * company's own domain, then it names the company and comes from the company or its hiring system.
 * When two applications match equally, the email is skipped rather than guessed.
 */
export function matchEmail(msg: Pick<MessageSummary, "threadId" | "from" | "subject">, apps: AppSignals[]): { app: AppSignals; by: MatchedBy } | null {
  const domain = domainOf(msg.from.email);
  const fromName = msg.from.name ?? "";
  const tests: [MatchedBy, (a: AppSignals) => boolean][] = [
    ["thread", (a) => a.threads.has(msg.threadId)],
    ["sender", (a) => a.emails.has(msg.from.email)],
    ["domain", (a) => !FREE_MAIL.has(domain) && (a.domains.has(domain) || domainIsCompany(domain, a.company))],
    [
      "company",
      (a) => mentionsCompany(fromName, a.company) || (isAtsDomain(domain) && mentionsCompany(msg.subject, a.company)),
    ],
  ];
  for (const [by, test] of tests) {
    const hits = apps.filter(test);
    if (hits.length === 1) return { app: hits[0]!, by };
    if (hits.length > 1) return null;
  }
  return null;
}

// ---------- what kind of email it is

/** The new part of an email: the quoted conversation below "On … wrote:" and "> " lines removed. */
export function newText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const twoLines = `${line} ${lines[i + 1] ?? ""}`;
    if (/^On .{4,200}wrote:\s*$/.test(line.trim()) || /^On .{4,200}wrote:\s*$/.test(twoLines.trim())) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(line.trim())) break;
    if (/^From: .+/.test(line) && out.some((l) => l.trim())) break; // Outlook-style quote
    if (/^>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

export type Classified = { kind: ReplyKind };
export type ReplyClassifier = {
  /** "rules.v1" now; a Claude model and prompt version later. */
  name: string;
  classify(email: { subject: string; text: string; from: { name: string | null; email: string } }): Classified | Promise<Classified>;
};

const REJECTION = [
  /not (to )?(be )?mov(e|ing) forward/,
  /decided (not to|to (move forward|proceed|pursue|go) with (other|another|a different))/,
  /(pursue|pursuing|proceed with|move forward with) other candidates/,
  /position has (now )?been filled/,
  /regret to inform/,
  /no longer (being )?(considering|under consideration|considered)/,
  /will not be (proceeding|progressing|moving)/,
  /unfortunately,? (we|the team|after careful)/,
];
const ACKNOWLEDGMENT = [
  /thank(s| you) for (applying|your application|submitting your application)/,
  /(we('ve| have)|has been) received your application/,
  /application (has been |was )?received/,
  /received your application/,
  /we('ll| will) (review|be reviewing) your (application|resume|profile|materials)/,
];
const SCHEDULING_LINK = /(calendly\.com|cal\.com\/|savvycal\.com|goodtime\.io|chilipiper\.com|youcanbook\.me|calendar\.app\.google|ashbyhq\.com\/[^\s]*schedul|greenhouse\.io\/[^\s]*schedul)/i;
const STRONG_INTERVIEW = [
  SCHEDULING_LINK,
  /(your|share (your|some)|send (me |us )?(your|some)) availability/,
  /(are|would|will) you (be )?(available|free|open) (for|to|on|this|next|sometime)/,
  /schedule (a|an|some|the) (time|call|chat|interview|conversation|meeting|screen)/,
  /(set|book) up (a|an|some) (time|call|chat|interview)/,
  /phone screen|recruiter screen|technical (interview|screen)|onsite|on-site|take-home/,
  /invite you (to|for) (an? )?(interview|chat|call|conversation)/,
  /(like|love) to (chat|talk|speak|connect|set up|schedule|learn more about you)/,
];
const WEAK_INTERVIEW = [/interview/, /next steps?/, /hop on a (quick )?call/, /quick (call|chat)/];

export const rulesClassifier: ReplyClassifier = {
  name: "rules.v1",
  classify({ subject, text }) {
    const t = `${subject}\n${newText(text)}`.toLowerCase().replace(/[’‘]/g, "'");
    const any = (rules: RegExp[]) => rules.some((r) => r.test(t));
    if (any(REJECTION)) return { kind: "rejection" };
    if (any(STRONG_INTERVIEW)) return { kind: "interview" };
    if (any(ACKNOWLEDGMENT)) return { kind: "acknowledgment" };
    if (any(WEAK_INTERVIEW)) return { kind: "interview" };
    if (/\?/.test(newText(text))) return { kind: "question" };
    return { kind: "other" };
  },
};

// ---------- replies you might send back

const NO_REPLY = /(^|[._-])(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|bounce)s?([._+-]|@)/i;
export const canReplyTo = (email: string) => !NO_REPLY.test(email);

/** "[[…]]" marks a part you must fill in; the Outbox won't send a draft that still has one. */
export const PLACEHOLDER = /\[\[[^\]]*\]\]/;

function firstName(name: string | null): string | null {
  if (!name) return null;
  if (/team|recruit|talent|hiring|careers|jobs|people|hr\b|no-?reply|notification|via\b/i.test(name)) return null;
  const first = name.replace(/["']/g, "").split(/[\s,]+/)[0] ?? "";
  return /^[A-Za-z][A-Za-z'-]{1,30}$/.test(first) ? first : null;
}

export type ReplyWriter = {
  name: string;
  /** A reply draft, or null when no reply is called for. */
  reply(input: { kind: ReplyKind; email: { subject: string; text: string; from: { name: string | null; email: string } }; match: MatchDetail }): {
    subject: string;
    body: string;
  } | null;
};

export const templateReplyWriter: ReplyWriter = {
  name: "template.v1",
  reply({ kind, email, match }) {
    if (kind !== "interview" && kind !== "question") return null;
    const subject = /^re:/i.test(email.subject.trim()) ? email.subject.trim() : `Re: ${email.subject.trim()}`;
    const hi = `Hi ${firstName(email.from.name) ?? "there"},`;
    const sign = ["Best,", ...[match.applicant?.name, match.applicant?.phone].filter((x): x is string => !!x)];
    const middle =
      kind === "question"
        ? ["Thanks for your note.", "", "[[answer their question]]"]
        : SCHEDULING_LINK.test(email.text)
          ? [`Thanks for getting back to me about the ${match.posting.title} role. I'd be glad to talk, and I'll book a time through your link.`]
          : [
              `Thanks for getting back to me about the ${match.posting.title} role. I'd be glad to talk. These times work for me:`,
              "",
              "[[two or three times that work for you, with your time zone]]",
              "",
              "Happy to work around your schedule if none of those suit.",
            ];
    return { subject, body: [hi, "", ...middle, "", ...sign].join("\n") };
  },
};

// ---------- the daily pass

export const INBOX_SETTINGS_KEY = "inbox_watcher";
/** Most emails looked at per run, to stay well inside Gmail's limits. */
export const INBOX_MAX_PER_RUN = 200;
/** Each search looks a little before the last one ended, in case Gmail indexed an email late. */
const OVERLAP_MS = 2 * 24 * 3600 * 1000;
/** Gmail search terms per query; a long OR list is split over several searches. */
const TERMS_PER_SEARCH = 15;

export type InboxStats = { searched: number; looked: number; matched: number; byKind: Partial<Record<ReplyKind, number>>; drafted: number; statusChanges: number };

/** What the watcher knows about each application you sent: threads, people and the company name. */
export async function appSignals(db: Db): Promise<AppSignals[]> {
  const apps = await db
    .select({ id: applications.id, status: applications.status, postingId: postings.id, company: postings.company, title: postings.title })
    .from(applications)
    .innerJoin(postings, eq(applications.postingId, postings.id))
    .where(ne(applications.status, "opened"));
  if (!apps.length) return [];
  const ids = apps.map((a) => a.id);
  const sent = await db
    .select({ applicationId: outreachDrafts.applicationId, threadId: outreachDrafts.gmailThreadId, to: outreachDrafts.toEmail })
    .from(outreachDrafts)
    .where(and(inArray(outreachDrafts.applicationId, ids), eq(outreachDrafts.status, "sent")));
  const people = await db
    .select({ postingId: contacts.postingId, email: contacts.email })
    .from(contacts)
    .where(inArray(contacts.postingId, apps.map((a) => a.postingId)));
  return apps.map((a) => {
    const emails = new Set(
      [...sent.filter((s) => s.applicationId === a.id).map((s) => s.to), ...people.filter((p) => p.postingId === a.postingId).map((p) => p.email)]
        .filter((e): e is string => !!e)
        .map((e) => e.toLowerCase()),
    );
    return {
      applicationId: a.id,
      status: a.status,
      company: a.company,
      title: a.title,
      threads: new Set(sent.filter((s) => s.applicationId === a.id && s.threadId).map((s) => s.threadId!)),
      emails,
      domains: new Set([...emails].map(domainOf).filter((d) => d && !FREE_MAIL.has(d))),
    };
  });
}

/** Gmail searches that find mail about these applications, and nothing else, since `after`. */
export function inboxQueries(apps: AppSignals[], after: Date): string[] {
  const quote = (s: string) => `"${s.replace(/"/g, "")}"`;
  const terms = [
    ...new Set([
      ...apps.flatMap((a) => [...a.emails].map((e) => `from:${e}`)),
      ...apps.flatMap((a) => [...a.domains].map((d) => `from:${d}`)),
      ...apps.filter((a) => companyWords(a.company).join("").length >= 3).map((a) => quote(a.company)),
    ]),
  ];
  const base = `in:inbox -from:me after:${Math.floor(after.getTime() / 1000)}`;
  const out: string[] = [];
  for (let i = 0; i < terms.length; i += TERMS_PER_SEARCH) out.push(`${base} {${terms.slice(i, i + TERMS_PER_SEARCH).join(" ")}}`);
  return out;
}

/** True once a person (not an automatic "we received it") has answered about this application. */
export async function hasHumanReply(db: Db, applicationId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: inboxMessages.id })
    .from(inboxMessages)
    .where(and(eq(inboxMessages.applicationId, applicationId), ne(inboxMessages.kind, "acknowledgment")))
    .limit(1);
  return !!row;
}

const STATUS_FOR: Partial<Record<ReplyKind, ApplicationStatus>> = { interview: "interviewing", rejection: "rejected" };

/**
 * One pass over your inbox. Reads headers of mail that might be about an application, opens only
 * the emails it can tie to one, and records them. Nothing is sent.
 */
export async function watchInbox(
  db: Db,
  reader: GmailReader,
  opts: { classifier?: ReplyClassifier; writer?: ReplyWriter; now?: Date; max?: number; log?: (line: string) => void } = {},
): Promise<InboxStats | { skipped: string }> {
  const classifier = opts.classifier ?? rulesClassifier;
  const writer = opts.writer ?? templateReplyWriter;
  const now = opts.now ?? new Date();
  const apps = await appSignals(db);
  if (!apps.length) return { skipped: "no applications yet" };

  // From a little before the last pass, but never before your first application.
  const [first] = await db
    .select({ at: sql<Date>`min(${applications.appliedAt})` })
    .from(applications)
    .where(ne(applications.status, "opened"));
  const earliest = new Date(new Date(first?.at ?? now).getTime() - 24 * 3600 * 1000);
  const [state] = await db.select().from(settings).where(eq(settings.key, INBOX_SETTINGS_KEY));
  const through = typeof state?.value.through === "string" ? new Date(state.value.through) : null;
  const after = through && through.getTime() - OVERLAP_MS > earliest.getTime() ? new Date(through.getTime() - OVERLAP_MS) : earliest;

  const stats: InboxStats = { searched: 0, looked: 0, matched: 0, byKind: {}, drafted: 0, statusChanges: 0 };
  const max = opts.max ?? INBOX_MAX_PER_RUN;
  const found = new Map<string, { id: string; threadId: string }>();
  for (const q of inboxQueries(apps, after)) {
    stats.searched++;
    for (const m of await reader.search(q, max - found.size)) found.set(m.id, m);
    if (found.size >= max) break;
  }
  const known = found.size
    ? new Set(
        (await db.select({ id: inboxMessages.gmailMessageId }).from(inboxMessages).where(inArray(inboxMessages.gmailMessageId, [...found.keys()]))).map(
          (r) => r.id,
        ),
      )
    : new Set<string>();

  const summaries: MessageSummary[] = [];
  for (const m of found.values()) {
    if (known.has(m.id)) continue;
    stats.looked++;
    summaries.push(await reader.summary(m.id));
  }
  // Oldest first, so the latest email decides where the application stands.
  summaries.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());

  for (const s of summaries) {
    const hit = matchEmail(s, apps);
    if (!hit) continue;
    const text = newText(await reader.text(s.id));
    const { kind } = await classifier.classify({ subject: s.subject, text, from: s.from });
    const [row] = await db
      .insert(inboxMessages)
      .values({
        applicationId: hit.app.applicationId,
        gmailMessageId: s.id,
        gmailThreadId: s.threadId,
        messageIdHeader: s.messageIdHeader,
        fromEmail: s.from.email,
        fromName: s.from.name,
        subject: s.subject,
        text,
        receivedAt: s.receivedAt,
        kind,
        matchedBy: hit.by,
        classifier: classifier.name,
      })
      .onConflictDoNothing()
      .returning({ id: inboxMessages.id });
    if (!row) continue;
    stats.matched++;
    stats.byKind[kind] = (stats.byKind[kind] ?? 0) + 1;
    const appId = hit.app.applicationId;
    await db.insert(events).values({ applicationId: appId, kind: "reply_received", detail: { inboxMessageId: row.id, kind, from: s.from.email } });

    const to = STATUS_FOR[kind];
    if (to && to !== hit.app.status) {
      await setApplicationStatus(db, appId, to, { inboxMessageId: row.id });
      hit.app.status = to;
      stats.statusChanges++;
    }
    // A person answered: follow-ups waiting in your Outbox would now be out of place.
    if (kind !== "acknowledgment") {
      const pending = await db
        .update(outreachDrafts)
        .set({ status: "discarded", updatedAt: sql`now()` })
        .where(and(eq(outreachDrafts.applicationId, appId), eq(outreachDrafts.kind, "follow_up"), eq(outreachDrafts.status, "draft")))
        .returning({ id: outreachDrafts.id });
      for (const p of pending) {
        await db.insert(events).values({ applicationId: appId, kind: "draft_discarded", detail: { draftId: p.id, reason: "they replied" } });
      }
    }
    if (canReplyTo(s.from.email)) {
      const match = await getMatch(db, (await postingIdFor(db, appId))!);
      const written = match ? writer.reply({ kind, email: { subject: s.subject, text, from: s.from }, match }) : null;
      if (written) {
        const [draft] = await db
          .insert(outreachDrafts)
          .values({
            applicationId: appId,
            kind: "reply",
            sequence: row.id,
            toEmail: s.from.email,
            toName: s.from.name,
            subject: written.subject,
            body: written.body,
            writer: writer.name,
            dueAt: now,
            gmailThreadId: s.threadId,
            inReplyTo: s.messageIdHeader,
          })
          .onConflictDoNothing()
          .returning({ id: outreachDrafts.id });
        if (draft) {
          stats.drafted++;
          await db.insert(events).values({ applicationId: appId, kind: "draft_created", detail: { draftId: draft.id, kind: "reply", inboxMessageId: row.id } });
        }
      }
    }
    opts.log?.(`Inbox: ${kind} from ${s.from.email} about ${hit.app.title} at ${hit.app.company}`);
  }

  await db
    .insert(settings)
    .values({ key: INBOX_SETTINGS_KEY, value: { through: now.toISOString() } })
    .onConflictDoUpdate({ target: settings.key, set: { value: { through: now.toISOString() }, updatedAt: sql`now()` } });
  return stats;
}

async function postingIdFor(db: Db, applicationId: number): Promise<number | null> {
  const [a] = await db.select({ postingId: applications.postingId }).from(applications).where(eq(applications.id, applicationId));
  return a?.postingId ?? null;
}

/** Moves an application to a stage and records it; from the inbox watcher or the Pipeline page. */
export async function setApplicationStatus(db: Db, applicationId: number, status: ApplicationStatus, detail: Record<string, unknown> = {}) {
  const [app] = await db.select({ status: applications.status }).from(applications).where(eq(applications.id, applicationId));
  if (!app) throw new Error("That application no longer exists.");
  if (app.status === status) return;
  await db.update(applications).set({ status, updatedAt: sql`now()` }).where(eq(applications.id, applicationId));
  await db.insert(events).values({ applicationId, kind: "status_changed", detail: { from: app.status, to: status, ...detail } });
}

// ---------- reading it back

export type ReplyItem = typeof inboxMessages.$inferSelect & {
  postingId: number;
  title: string;
  company: string;
  /** A reply draft waiting in the Outbox for this email. */
  draftId: number | null;
};

/** Emails the watcher recorded since `since` (all of them when null), newest first. */
export async function listReplies(db: Db, opts: { since?: Date | null; applicationId?: number } = {}): Promise<ReplyItem[]> {
  const rows = await db
    .select({ m: inboxMessages, postingId: postings.id, title: postings.title, company: postings.company })
    .from(inboxMessages)
    .innerJoin(applications, eq(inboxMessages.applicationId, applications.id))
    .innerJoin(postings, eq(applications.postingId, postings.id))
    .where(
      and(
        ...(opts.since ? [gt(inboxMessages.createdAt, opts.since)] : []),
        ...(opts.applicationId ? [eq(inboxMessages.applicationId, opts.applicationId)] : []),
      ),
    )
    .orderBy(desc(inboxMessages.receivedAt), desc(inboxMessages.id));
  const drafts = rows.length
    ? await db
        .select({ id: outreachDrafts.id, sequence: outreachDrafts.sequence })
        .from(outreachDrafts)
        .where(and(eq(outreachDrafts.kind, "reply"), eq(outreachDrafts.status, "draft"), inArray(outreachDrafts.sequence, rows.map((r) => r.m.id))))
    : [];
  return rows.map((r) => ({ ...r.m, postingId: r.postingId, title: r.title, company: r.company, draftId: drafts.find((d) => d.sequence === r.m.id)?.id ?? null }));
}

export async function repliesForPosting(db: Db, postingId: number): Promise<ReplyItem[]> {
  const [app] = await db.select({ id: applications.id }).from(applications).where(eq(applications.postingId, postingId));
  return app ? listReplies(db, { applicationId: app.id }) : [];
}

export type PipelineItem = {
  applicationId: number;
  postingId: number;
  status: ApplicationStatus;
  title: string;
  company: string;
  appliedAt: Date | null;
  openedAt: Date;
  lastActivity: Date;
  lastReply: { kind: ReplyKind; from: string; at: Date } | null;
  emailsSent: number;
  waiting: number;
};

/** Every application with where it stands, most recent activity first. */
export async function listPipeline(db: Db): Promise<PipelineItem[]> {
  const apps = await db
    .select({ a: applications, title: postings.title, company: postings.company })
    .from(applications)
    .innerJoin(postings, eq(applications.postingId, postings.id))
    .orderBy(asc(applications.id));
  if (!apps.length) return [];
  const ids = apps.map((r) => r.a.id);
  const last = await db
    .select({ applicationId: events.applicationId, at: sql<Date>`max(${events.createdAt})` })
    .from(events)
    .where(inArray(events.applicationId, ids))
    .groupBy(events.applicationId);
  const replies = await db
    .select({ applicationId: inboxMessages.applicationId, kind: inboxMessages.kind, from: inboxMessages.fromEmail, at: inboxMessages.receivedAt })
    .from(inboxMessages)
    .where(inArray(inboxMessages.applicationId, ids))
    .orderBy(desc(inboxMessages.receivedAt));
  const drafts = await db
    .select({ applicationId: outreachDrafts.applicationId, status: outreachDrafts.status, dueAt: outreachDrafts.dueAt })
    .from(outreachDrafts)
    .where(inArray(outreachDrafts.applicationId, ids));
  const now = Date.now();
  return apps
    .map(({ a, title, company }) => {
      const reply = replies.find((r) => r.applicationId === a.id);
      const at = last.find((l) => l.applicationId === a.id)?.at;
      return {
        applicationId: a.id,
        postingId: a.postingId,
        status: a.status,
        title,
        company,
        appliedAt: a.appliedAt,
        openedAt: a.openedAt,
        lastActivity: at ? new Date(at) : a.updatedAt,
        lastReply: reply ? { kind: reply.kind, from: reply.from, at: reply.at } : null,
        emailsSent: drafts.filter((d) => d.applicationId === a.id && d.status === "sent").length,
        waiting: drafts.filter((d) => d.applicationId === a.id && d.status === "draft" && d.dueAt.getTime() <= now).length,
      };
    })
    .sort((x, y) => y.lastActivity.getTime() - x.lastActivity.getTime());
}
