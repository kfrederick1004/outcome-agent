import { LOCAL_MODEL_PREFIX, SUB_SCORE_KEYS, buildPacket, getMatch } from "@outcome/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "../../../lib/db";
import { ApplyPanel } from "./packet";

export const dynamic = "force-dynamic";

const VIA: Record<string, string> = { remotive: "via Remotive", hn_whos_hiring: "via HN Who's Hiring" };

export default async function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const match = await getMatch(getDb(), id);
  if (!match) notFound();

  const { posting, score, application, resume } = match;
  const packet = buildPacket(match);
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
            {[posting.company, posting.location, score && score.employmentType.replace("_", " "), VIA[posting.sourceType]]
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

      {score && score.reasons.length > 0 && (
        <section>
          <h2>Why it matched</h2>
          <ul className="reasons">
            {score.reasons.map((r, i) => (
              <li key={i} className={r.polarity}>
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
