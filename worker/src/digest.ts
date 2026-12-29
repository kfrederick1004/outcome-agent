import { digests, draftLabel, listOutbox, listReplies, listTodayPostings, sources, type Db, type OutboxItem, type ReplyItem, type TodayItem } from "@outcome/db";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { SelfMailer } from "@outcome/db";
import { listNames, renderDigest as renderSharedDigest, type DigestEmail, type Notifier } from "@outcome/core";

/** Most matches in one email when MATCH_DAILY_LIMIT isn't given. */
export const DIGEST_MAX_ITEMS = 25;
/** Where the review app runs; set APP_URL when it is somewhere else. */
const TODAY_URL = "http://localhost:3000";

export type DigestStats =
  | { skipped: string }
  | { status: "sent" | "failed"; matches: number; included: number; recipient: string; error?: string };

/**
 * Matches at or above the threshold, posted in the last `maxAgeHours` (all of them when omitted),
 * that no earlier sent digest included, best first.
 */
export async function newMatches(
  db: Db,
  threshold: number,
  maxAgeHours?: number,
  now?: Date,
  requirePay = false,
): Promise<TodayItem[]> {
  const sent = await db.select({ ids: digests.postingIds }).from(digests).where(eq(digests.status, "sent"));
  const already = new Set(sent.flatMap((d) => d.ids));
  const matches = await listTodayPostings(db, { all: maxAgeHours === undefined, maxAgeHours, now, minScore: threshold, requirePay });
  return matches.filter((m) => !already.has(m.postingId));
}

/** When the last digest went out, or null before the first. */
async function lastDigestAt(db: Db): Promise<Date | null> {
  const [last] = await db
    .select({ at: digests.createdAt })
    .from(digests)
    .where(eq(digests.status, "sent"))
    .orderBy(desc(digests.createdAt))
    .limit(1);
  return last?.at ?? null;
}

/** Replies the inbox watcher found since the last sent digest, oldest first. */
export async function newReplies(db: Db): Promise<ReplyItem[]> {
  return (await listReplies(db, { since: await lastDigestAt(db) })).reverse();
}

/** Companies whose job boards YC discovery added since the last sent digest, oldest first. */
export async function newBoards(db: Db): Promise<string[]> {
  const at = await lastDigestAt(db);
  const last = at ? { at } : null;
  const rows = await db
    .select({ name: sources.name, config: sources.config })
    .from(sources)
    .where(and(eq(sources.origin, "yc"), ...(last ? [gt(sources.createdAt, last.at)] : [])))
    .orderBy(asc(sources.createdAt), asc(sources.id));
  return rows.map((r) => (typeof r.config.company === "string" ? r.config.company : r.name));
}

export { listNames };

const VIA: Partial<Record<TodayItem["sourceType"], string>> = {
  remotive: "via Remotive",
  remoteok: "via Remote OK",
  himalayas: "via Himalayas",
  jobicy: "via Jobicy",
  hn_whos_hiring: "via HN Who's Hiring",
};

const REPLY_WORD: Record<ReplyItem["kind"], string> = {
  interview: "Interview request",
  question: "Question",
  rejection: "Rejection",
  acknowledgment: "Application received",
  other: "Email",
};

/** "Interview request from Jane Doe: Engineer at Acme. Reply drafted in your Outbox." */
export function replyLine(r: ReplyItem): string {
  const who = r.fromName ?? r.fromEmail;
  const next =
    r.kind === "rejection"
      ? "Moved to Closed; follow-ups stopped."
      : r.kind === "acknowledgment"
        ? null
        : r.draftId
          ? "Reply drafted in your Outbox."
          : r.kind === "interview"
            ? "Answer it from the email itself: it came from a no-reply address."
            : "Have a look.";
  return [`${REPLY_WORD[r.kind]} from ${who}: ${r.title} at ${r.company}.`, next].filter(Boolean).join(" ");
}

export type { DigestEmail } from "@outcome/core";

/** Base URL of the review app in digest links. */
export const appUrl = () => process.env.APP_URL?.replace(/\/$/, "") || TODAY_URL;

/** Maps the database's matches, replies and Outbox to the shared renderer in @outcome/core. */
export function renderDigest(opts: {
  items: TodayItem[];
  total: number;
  threshold: number;
  problems?: string[];
  /** Companies whose boards were added by YC discovery since the last digest. */
  newBoards?: string[];
  /** Emails waiting for you to review and send. */
  outbox?: OutboxItem[];
  /** Replies about your applications since the last digest. */
  replies?: ReplyItem[];
  /** Only postings posted this recently were included. */
  maxAgeHours?: number;
}): DigestEmail {
  const meta = (i: TodayItem) =>
    [i.company, i.location, i.score.employmentType !== "unknown" && i.score.employmentType.replace("_", " "), VIA[i.sourceType]]
      .filter(Boolean)
      .join(" · ");
  const quoted = (r: TodayItem["score"]["reasons"][number]) => ({ claim: r.claim, quote: r.postingQuote });
  return renderSharedDigest({
    appUrl: appUrl(),
    total: opts.total,
    threshold: opts.threshold,
    problems: opts.problems,
    newBoards: opts.newBoards,
    maxAgeHours: opts.maxAgeHours,
    items: opts.items.map((i) => ({
      score: i.score.overall,
      title: i.title,
      company: i.company,
      url: i.url,
      meta: meta(i),
      summary: i.score.summary,
      strengths: i.score.reasons.filter((r) => r.polarity === "strength").map(quoted),
      gaps: i.score.reasons.filter((r) => r.polarity === "gap").map(quoted),
      resume: i.recommendedResume,
    })),
    outbox: (opts.outbox ?? []).map(
      (d) => `${draftLabel(d)}: ${d.title} at ${d.company}${d.toEmail ? ` (to ${d.toEmail})` : " (needs a recipient)"}`,
    ),
    replies: (opts.replies ?? []).map((r) => ({ kind: r.kind, line: replyLine(r) })),
  });
}

/** The Gmail digest as a Notifier: sends to your own address only. */
export function gmailNotifier(mailer: SelfMailer): Notifier {
  return {
    name: "gmail",
    recipient: mailer.address,
    async deliver(email) {
      const { id } = await mailer.sendToSelf(email);
      return { delivered: true, id };
    },
  };
}

/** Sends today's digest to you and records it. A failed send is recorded but not counted as sent. */
export async function sendDigest(
  db: Db,
  opts: { runId: number; mailer: SelfMailer; threshold: number; maxAgeHours?: number; limit?: number; requirePay?: boolean; problems?: string[] },
): Promise<DigestStats> {
  const all = await newMatches(db, opts.threshold, opts.maxAgeHours, undefined, opts.requirePay);
  const items = all.slice(0, opts.limit ?? DIGEST_MAX_ITEMS);
  const email = renderDigest({
    items,
    total: all.length,
    threshold: opts.threshold,
    problems: opts.problems,
    newBoards: await newBoards(db),
    outbox: await listOutbox(db),
    replies: await newReplies(db),
    maxAgeHours: opts.maxAgeHours,
  });
  const base = {
    runId: opts.runId,
    recipient: opts.mailer.address,
    subject: email.subject,
    threshold: opts.threshold,
    postingIds: items.map((i) => i.postingId),
  };
  let gmailMessageId: string;
  try {
    gmailMessageId = (await gmailNotifier(opts.mailer).deliver(email)).id ?? "";
  } catch (err) {
    const error = (err as Error).message;
    await db.insert(digests).values({ ...base, status: "failed", error });
    return { status: "failed", matches: all.length, included: items.length, recipient: opts.mailer.address, error };
  }
  // Only the send is guarded: once Gmail has the email, a failure here must not be recorded as "failed",
  // or the same matches would be sent again tomorrow.
  await db.insert(digests).values({ ...base, status: "sent", gmailMessageId });
  return { status: "sent", matches: all.length, included: items.length, recipient: opts.mailer.address };
}
