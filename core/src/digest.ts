/**
 * The morning digest email, rendered from plain data. The worker's Gmail digest and the demo's
 * on-screen preview both call this one function, so the preview is exactly what would be sent.
 */

export type DigestEmail = { subject: string; text: string; html: string };

export type DigestMatch = {
  score: number;
  title: string;
  company: string;
  url: string;
  /** "Acme · Remote · full time · via Remotive" */
  meta: string;
  summary: string;
  strengths: { claim: string; quote: string }[];
  gaps: { claim: string; quote: string }[];
  resume?: string | null;
};

export const REPLY_KINDS = ["interview", "question", "rejection", "acknowledgment", "other"] as const;
export type DigestReply = { kind: (typeof REPLY_KINDS)[number]; line: string };

export type DigestInput = {
  items: DigestMatch[];
  total: number;
  threshold: number;
  /** Base URL of the review app, for links. */
  appUrl: string;
  problems?: string[];
  /** Companies whose boards were added by discovery since the last digest. */
  newBoards?: string[];
  /** One line per email waiting in the Outbox. */
  outbox?: string[];
  /** Replies about your applications since the last digest. */
  replies?: DigestReply[];
  /** Only postings posted this recently were included. */
  maxAgeHours?: number;
};

/** "Acme, Beta and Gamma", or "Acme, Beta, … and 12 more". */
export function listNames(names: string[], max = 12): string {
  if (names.length <= 1) return names.join("");
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderDigest(opts: DigestInput): DigestEmail {
  const { items, total, threshold } = opts;
  const TODAY_URL = opts.appUrl;
  const replies = opts.replies ?? [];
  const replyLines = replies.map((r) => r.line);
  const PIPELINE_URL = `${TODAY_URL}/pipeline`;
  const replyIntro = replies.length ? `Replies about your applications (${PIPELINE_URL}):` : null;
  const outboxLines = opts.outbox ?? [];
  const OUTBOX_URL = `${TODAY_URL}/outbox`;
  const outbox = outboxLines;
  const outboxIntro = outbox.length
    ? `${outbox.length} email${outbox.length === 1 ? "" : "s"} ready for you to review and send: ${OUTBOX_URL}`
    : null;
  const problems = opts.problems ?? [];
  const more = total - items.length;
  const top = items[0];
  const counted = (kind: DigestReply["kind"], one: string, many: string) => {
    const n = replies.filter((r) => r.kind === kind).length;
    return n ? `${n} ${n === 1 ? one : many} · ` : "";
  };
  const toSend =
    counted("interview", "interview request", "interview requests") +
    counted("question", "question", "questions") +
    counted("rejection", "rejection", "rejections") +
    (outbox.length ? `${outbox.length} email${outbox.length === 1 ? "" : "s"} to send · ` : "");
  const subject = top
    ? `Outcome Agent: ${toSend}${total} new match${total === 1 ? "" : "es"} · top ${top.score}: ${top.title} at ${top.company}`
    : `Outcome Agent: ${toSend}no new matches${toSend ? "" : " today"}`;

  const meta = (i: DigestMatch) => i.meta;
  const strengths = (i: DigestMatch) => i.strengths.slice(0, 2);
  const gaps = (i: DigestMatch) => i.gaps.slice(0, 1);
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
      `${i.score}  ${i.title}`,
      `    ${meta(i)}`,
      `    ${i.summary}`,
      ...strengths(i).map((r) => `    + ${r.claim} "${r.quote}"`),
      ...gaps(i).map((r) => `    - ${r.claim} "${r.quote}"`),
      ...(i.resume ? [`    Resume: ${i.resume}`] : []),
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
<div><span style="font-weight:700;font-size:20px;margin-right:8px">${i.score}</span><a href="${esc(i.url)}" style="font-weight:600;font-size:16px">${esc(i.title)}</a></div>
<div style="${muted}">${esc(meta(i))}</div>
<p style="margin:6px 0">${esc(i.summary)}</p>
${[...strengths(i).map((r) => ["#1a7f37", "+", r] as const), ...gaps(i).map((r) => ["#b42318", "−", r] as const)]
  .map(
    ([color, sign, r]) =>
      `<div style="font-size:14px"><b style="color:${color}">${sign}</b> ${esc(r.claim)} <i style="color:#666">“${esc(r.quote)}”</i></div>`,
  )
  .join("\n")}
${i.resume ? `<div style="${muted};margin-top:4px">Resume: ${esc(i.resume)}</div>` : ""}
</div>`,
  )
  .join("\n")}
<div style="border-top:1px solid #e5e5e5;padding-top:12px;${muted}">${footer.map((f) => esc(f).replace(TODAY_URL, `<a href="${TODAY_URL}">${TODAY_URL}</a>`)).join("<br>")}</div>
</body></html>`;

  return { subject, text, html };
}

