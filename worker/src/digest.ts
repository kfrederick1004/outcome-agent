import { digests, listTodayPostings, type Db, type TodayItem } from "@outcome/db";
import { eq } from "drizzle-orm";
import type { SelfMailer } from "./gmail/gmail";

/** Most matches in one email; the rest come the next morning, best first. */
export const DIGEST_MAX_ITEMS = 25;
const TODAY_URL = "http://localhost:3000";

export type DigestStats =
  | { skipped: string }
  | { status: "sent" | "failed"; matches: number; included: number; recipient: string; error?: string };

/** Matches at or above the threshold that no earlier sent digest included, best first. */
export async function newMatches(db: Db, threshold: number): Promise<TodayItem[]> {
  const sent = await db.select({ ids: digests.postingIds }).from(digests).where(eq(digests.status, "sent"));
  const already = new Set(sent.flatMap((d) => d.ids));
  const matches = await listTodayPostings(db, { all: true, minScore: threshold });
  return matches.filter((m) => !already.has(m.postingId));
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const VIA: Partial<Record<TodayItem["sourceType"], string>> = {
  remotive: "via Remotive",
  hn_whos_hiring: "via HN Who's Hiring",
};

export type DigestEmail = { subject: string; text: string; html: string };

export function renderDigest(opts: {
  items: TodayItem[];
  total: number;
  threshold: number;
  problems?: string[];
}): DigestEmail {
  const { items, total, threshold } = opts;
  const problems = opts.problems ?? [];
  const more = total - items.length;
  const top = items[0];
  const subject = top
    ? `Outcome Agent: ${total} new match${total === 1 ? "" : "es"} · top ${top.score.overall}: ${top.title} at ${top.company}`
    : "Outcome Agent: no new matches today";

  const meta = (i: TodayItem) =>
    [i.company, i.location, i.score.employmentType !== "unknown" && i.score.employmentType.replace("_", " "), VIA[i.sourceType]]
      .filter(Boolean)
      .join(" · ");
  const strengths = (i: TodayItem) => i.score.reasons.filter((r) => r.polarity === "strength").slice(0, 2);
  const gaps = (i: TodayItem) => i.score.reasons.filter((r) => r.polarity === "gap").slice(0, 1);

  const intro = top
    ? `${total} new posting${total === 1 ? "" : "s"} scored ${threshold} or higher since your last digest.`
    : `Nothing new scored ${threshold} or higher since your last digest. The run finished; there's nothing to review.`;
  const footer = [
    more > 0 ? `${more} more will come in tomorrow's digest, best first.` : null,
    `Full list with reasons: ${TODAY_URL}`,
    "Nothing has been sent or applied for. Open a posting to apply.",
  ].filter(Boolean) as string[];

  const text = [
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
  opts: { runId: number; mailer: SelfMailer; threshold: number; problems?: string[] },
): Promise<DigestStats> {
  const all = await newMatches(db, opts.threshold);
  const items = all.slice(0, DIGEST_MAX_ITEMS);
  const email = renderDigest({ items, total: all.length, threshold: opts.threshold, problems: opts.problems });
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
