import {
  LOCAL_MODEL_PREFIX,
  SUB_SCORE_KEYS,
  buildPacket,
  draftLabel,
  draftsForPosting,
  repliesForPosting,
  getMatch,
  linkedinSearches,
  refreshContacts,
} from "@outcome/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { REPLY_LABEL } from "../../../../lib/labels";
import { getDb } from "../../../../lib/db";
import { AddContact } from "./contacts";
import { ApplyPanel } from "./packet";

export const dynamic = "force-dynamic";

const VIA: Record<string, string> = {
  remotive: "via Remotive",
  hn_whos_hiring: "via HN Who's Hiring",
  remoteok: "via Remote OK",
  himalayas: "via Himalayas",
  jobicy: "via Jobicy",
};

export default async function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const match = await getMatch(getDb(), id);
  if (!match) notFound();

  const { posting, score, application, resume } = match;
  const packet = buildPacket(match);
  const people = await refreshContacts(getDb(), id);
  const emails = await draftsForPosting(getDb(), id);
  const replies = await repliesForPosting(getDb(), id);
  const local = score?.model.startsWith(LOCAL_MODEL_PREFIX) ?? false;
  // Once applied, show what you kept, not fresh drafts.
  const answers = application?.status === "applied" && application.answers.length ? application.answers : packet.answers;

  return (
    <main>
      <p>
        <Link href="/">← Today</Link>
      </p>
      <article>
        <div className="score" title="Overall fit, 0–100">
          {score?.overall ?? "–"}
        </div>
        <div>
          <h1 className="match-title">{posting.title}</h1>
          <div className="muted">
            {[posting.company, posting.location, score?.employmentType.replace("_", " "), VIA[posting.sourceType]]
              .filter(Boolean)
              .join(" · ")}{" "}
            · <a href={posting.url} target="_blank" rel="noreferrer">posting ↗</a>
          </div>
          {score && (
            <>
              <div className="subscores">
                {SUB_SCORE_KEYS.map((k) => (
                  <span key={k}>
                    {k} <strong>{score.subScores[k] ?? "–"}</strong>
                  </span>
                ))}
                <span className="muted">{local ? "ranked locally" : "scored by Claude"}</span>
              </div>
              <p>{score.summary}</p>
            </>
          )}
        </div>
      </article>

      <ApplyPanel
        postingId={posting.id}
        applyUrl={posting.applyUrl}
        formIsDirect={posting.applyUrl !== posting.url}
        resume={resume ? { id: resume.id, label: resume.label, hasFile: !!resume.filePath } : null}
        contact={packet.contact}
        answers={answers}
        missing={packet.missing}
        status={application?.status ?? null}
        appliedAt={application?.appliedAt?.toISOString() ?? null}
      />

      <section>
        <h2>Contacts and follow-up</h2>
        {people.length > 0 ? (
          <ul>
            {people.map((c) => (
              <li key={c.id}>
                {c.name ? `${c.name} ` : ""}
                {c.email && <code>{c.email}</code>}{" "}
                <span className="muted small">{c.source === "manual" ? "added by you" : c.note ? `from the posting: “${c.note}”` : ""}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            The posting names no one to write to. Look yourself, then add them here:{" "}
            {linkedinSearches(posting.company).map((l, i) => (
              <span key={l.url}>
                {i > 0 && " · "}
                <a href={l.url} target="_blank" rel="noreferrer">
                  {l.label} ↗
                </a>
              </span>
            ))}
          </p>
        )}
        <AddContact postingId={posting.id} />
        {replies.length > 0 && (
          <>
            <h3>Replies</h3>
            <ul className="emails">
              {replies.map((r) => (
                <li key={r.id}>
                  <span className={`kind ${r.kind}`}>{REPLY_LABEL[r.kind]}</span> from {r.fromName ?? r.fromEmail} on{" "}
                  {r.receivedAt.toLocaleDateString()}: <em>{r.subject}</em>
                  {r.draftId && (
                    <>
                      {" "}
                      · <Link href="/outbox">reply drafted in Outbox</Link>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {emails.length > 0 ? (
          <ul className="emails">
            {emails.map((e) => (
              <li key={e.id}>
                {draftLabel(e)}: <strong>{e.status}</strong>
                {e.toEmail ? ` to ${e.toEmail}` : ""}
                {e.sentAt ? ` on ${e.sentAt.toLocaleDateString()}` : ""}
                {e.status === "draft" && (
                  <>
                    {" "}
                    · <Link href="/outbox">review in Outbox</Link>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">
            When you mark this applied, the agent drafts an introduction to the best contact here, and follow-ups 5 and 12
            weekdays later. They wait in your Outbox until you send them.
          </p>
        )}
      </section>

      {score && score.reasons.length > 0 && (
        <section>
          <h2>Why it matched</h2>
          <ul className="reasons">
            {score.reasons.map((r) => (
              <li key={`${r.polarity}:${r.claim}:${r.postingQuote}`} className={r.polarity}>
                {r.claim} <q>{r.postingQuote}</q>
              </li>
            ))}
          </ul>
        </section>
      )}

      <details>
        <summary>Full posting text</summary>
        <pre className="posting-text">{posting.descriptionText}</pre>
      </details>
    </main>
  );
}
