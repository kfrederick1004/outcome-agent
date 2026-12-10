import { digests, draftLabel, listOutbox, listReplies, listTodayPostings, sources, type Db, type OutboxItem, type ReplyItem, type TodayItem } from "@outcome/db";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { SelfMailer } from "@outcome/db";

/** Most matches in one email when MATCH_DAILY_LIMIT isn't given. */
export const DIGEST_MAX_ITEMS = 25;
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

/** "Acme, Beta and Gamma", or "Acme, Beta, … and 12 more". */
export function listNames(names: string[], max = 12): string {
  if (names.length <= 1) return names.join("");
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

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

export type DigestEmail = { subject: string; text: string; html: string };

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
  const { items, total, threshold } = opts;
  const replies = opts.replies ?? [];
  const replyLines = replies.map(replyLine);
  const PIPELINE_URL = `${TODAY_URL}/pipeline`;
  const replyIntro = replies.length ? `Replies about your applications (${PIPELINE_URL}):` : null;
  const outbox = opts.outbox ?? [];
  const OUTBOX_URL = `${TODAY_URL}/outbox`;
  const outboxLines = outbox.map(
    (d) => `${draftLabel(d)}: ${d.title} at ${d.company}${d.toEmail ? ` (to ${d.toEmail})` : " (needs a recipient)"}`,
  );
  const outboxIntro = outbox.length
    ? `${outbox.length} email${outbox.length === 1 ? "" : "s"} ready for you to review and send: ${OUTBOX_URL}`
    : null;
  const problems = opts.problems ?? [];
  const more = total - items.length;
  const top = items[0];
  const counted = (kind: ReplyItem["kind"], one: string, many: string) => {
    const n = replies.filter((r) => r.kind === kind).length;
    return n ? `${n} ${n === 1 ? one : many} · ` : "";
  };
  const toSend =
    counted("interview", "interview request", "interview requests") +
    counted("question", "question", "questions") +
    counted("rejection", "rejection", "rejections") +
    (outbox.length ? `${outbox.length} email${outbox.length === 1 ? "" : "s"} to send · ` : "");
  const subject = top
    ? `Outcome Agent: ${toSend}${total} new match${total === 1 ? "" : "es"} · top ${top.score.overall}: ${top.title} at ${top.company}`
    : `Outcome Agent: ${toSend}no new matches${toSend ? "" : " today"}`;

  const meta = (i: TodayItem) =>
    [i.company, i.location, i.score.employmentType !== "unknown" && i.score.employmentType.replace("_", " "), VIA[i.sourceType]]
      .filter(Boolean)
      .join(" · ");
  const strengths = (i: TodayItem) => i.score.reasons.filter((r) => r.polarity === "strength").slice(0, 2);
  const gaps = (i: TodayItem) => i.score.reasons.filter((r) => r.polarity === "gap").slice(0, 1);

  const posted = opts.maxAgeHours ? `, posted in the last ${opts.maxAgeHours} hours` : " since your last digest";
  const intro = top
    ? `${total} new posting${total === 1 ? "" : "s"} scored ${threshold} or higher${posted}.`
    : `Nothing new scored ${threshold} or higher${posted}. The run finished; there's nothing to review.`;
  const boards = opts.newBoards ?? [];
  const footer = [
    more > 0 ? `${more} more matched but ranked below these; they're on the Today page.` : null,
    boards.length
      ? `Now watching ${boards.length} new startup job board${boards.length === 1 ? "" : "s"} found through YC: ${listNames(boards)}.`
      : null,
    `Full list with reasons: ${TODAY_URL}`,
    "Nothing has been sent or applied for. Open a posting to apply.",
  ].filter(Boolean) as string[];

  const text = [
    ...(replyIntro ? [replyIntro, ...replyLines.map((l) => `  - ${l}`), ""] : []),
    ...(outboxIntro ? [outboxIntro, ...outboxLines.map((l) => `  - ${l}`), ""] : []),
    intro,
    ...problems.map((p) => `Note: ${p}`),
    "",
    ...items.flatMap((i) => [
      `${i.score.overall}  ${i.title}`,
      `    ${meta(i)}`,
      `    ${i.score.summary}`,
      ...strengths(i).map((r) => `    + ${r.claim} "${r.postingQuote}"`),
      ...gaps(i).map((r) => `    - ${r.claim} "${r.postingQuote}"`),
      ...(i.recommendedResume ? [`    Resume: ${i.recommendedResume}`] : []),
      `    ${i.url}`,
      "",
    ]),
    ...footer,
  ].join("\n");

  const muted = "color:#666;font-size:13px";
  const html = `<!doctype html><html><body style="font:15px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;max-width:640px;margin:0 auto;padding:16px;color:#1a1a1a">
${
  replyIntro
    ? `<div style="background:#f0fdf4;border-radius:8px;padding:10px 14px;margin-bottom:12px"><b>Replies about your applications.</b> <a href="${PIPELINE_URL}">Open your pipeline</a><ul style="margin:6px 0 0;padding-left:18px">${replyLines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`
    : ""
}
${
  outboxIntro
    ? `<div style="background:#eff6ff;border-radius:8px;padding:10px 14px;margin-bottom:12px"><b>${outbox.length} email${outbox.length === 1 ? "" : "s"} ready to send.</b> <a href="${OUTBOX_URL}">Review in your Outbox</a><ul style="margin:6px 0 0;padding-left:18px">${outboxLines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`
    : ""
}
<p>${esc(intro)}</p>
${problems.map((p) => `<p style="color:#b42318;font-size:13px">Note: ${esc(p)}</p>`).join("\n")}
${items
  .map(
    (i) => `<div style="border-top:1px solid #e5e5e5;padding:12px 0">
<div><span style="font-weight:700;font-size:20px;margin-right:8px">${i.score.overall}</span><a href="${esc(i.url)}" style="font-weight:600;font-size:16px">${esc(i.title)}</a></div>
<div style="${muted}">${esc(meta(i))}</div>
<p style="margin:6px 0">${esc(i.score.summary)}</p>
${[...strengths(i).map((r) => ["#1a7f37", "+", r] as const), ...gaps(i).map((r) => ["#b42318", "−", r] as const)]
  .map(
    ([color, sign, r]) =>
      `<div style="font-size:14px"><b style="color:${color}">${sign}</b> ${esc(r.claim)} <i style="color:#666">“${esc(r.postingQuote)}”</i></div>`,
  )
  .join("\n")}
${i.recommendedResume ? `<div style="${muted};margin-top:4px">Resume: ${esc(i.recommendedResume)}</div>` : ""}
</div>`,
  )
  .join("\n")}
<div style="border-top:1px solid #e5e5e5;padding-top:12px;${muted}">${footer.map((f) => esc(f).replace(TODAY_URL, `<a href="${TODAY_URL}">${TODAY_URL}</a>`)).join("<br>")}</div>
</body></html>`;

  return { subject, text, html };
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
    gmailMessageId = (await opts.mailer.sendToSelf(email)).id;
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
