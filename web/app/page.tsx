import { SUB_SCORE_KEYS, listTodayPostings, type TodayItem } from "@outcome/db";
import Link from "next/link";
import { getDb } from "../lib/db";

export const dynamic = "force-dynamic";

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const all = (await searchParams).all === "1";
  const items = await listTodayPostings(getDb(), { all });

  return (
    <main>
      <header>
        <h1>Today</h1>
        <span className="muted">
          {items.length} scored {all ? "postings" : "in the last 24 hours"} ·{" "}
          <Link href={all ? "/" : "/?all=1"}>{all ? "show last 24 hours" : "show all"}</Link>
        </span>
      </header>
      {items.length === 0 ? (
        <p className="muted">
          No scored postings {all ? "yet" : "in the last 24 hours"}. Run <code>pnpm worker:run</code> to fetch and
          score new postings.
        </p>
      ) : (
        items.map((item) => <Posting key={item.postingId} item={item} />)
      )}
    </main>
  );
}

function Posting({ item }: { item: TodayItem }) {
  const { score } = item;
  const strengths = score.reasons.filter((r) => r.polarity === "strength");
  const gaps = score.reasons.filter((r) => r.polarity === "gap");
  return (
    <article>
      <div className="score" title="Overall fit, 0–100">
        {score.overall}
      </div>
      <div>
        <h2>{item.title}</h2>
        <div className="muted">
          {item.company}
          {item.location ? ` · ${item.location}` : ""}
          {item.alsoPostedIn.length ? ` · also posted in ${item.alsoPostedIn.join(", ")}` : ""}
          {` · ${score.employmentType.replace("_", " ")}`}
        </div>
        <div className="subscores">
          {SUB_SCORE_KEYS.map((k) => (
            <span key={k}>
              {k} <strong>{score.subScores[k] ?? "–"}</strong>
            </span>
          ))}
        </div>
        <p>{score.summary}</p>
        <ul className="reasons">
          {[...strengths, ...gaps].map((r, i) => (
            <li key={i} className={r.polarity}>
              {r.claim} <q>{r.postingQuote}</q>{" "}
              {r.factKeys.length > 0 && <span className="muted">({r.factKeys.join(", ")})</span>}
            </li>
          ))}
        </ul>
        <div>
          <a className="apply" href={item.url} target="_blank" rel="noreferrer">
            Open posting to apply ↗
          </a>
          {item.recommendedResume && <span className="muted"> · use resume: {item.recommendedResume}</span>}
        </div>
        <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.35rem" }}>
          {score.model} · {score.promptVersion}
          {score.costUsd !== null ? ` · $${score.costUsd.toFixed(4)}` : ""}
          {score.rejectedReasons.length ? ` · ${score.rejectedReasons.length} reason(s) dropped for bad citations` : ""}
        </div>
      </div>
    </article>
  );
}
