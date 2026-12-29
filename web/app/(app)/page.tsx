import {
  LOCAL_MODEL_PREFIX,
  SUB_SCORE_KEYS,
  applicationStatuses,
  listTodayPostings,
  readMatchThreshold,
  readDailyLimit,
  readMaxAgeHours,
  readRequirePay,
  type TodayItem,
} from "@outcome/db";
import Link from "next/link";
import { getDb } from "../../lib/db";

export const dynamic = "force-dynamic";

type Params = { all?: string; below?: string };

function href(p: { all: boolean; below: boolean }) {
  const q = new URLSearchParams();
  if (p.all) q.set("all", "1");
  if (p.below) q.set("below", "1");
  return q.size ? `/?${q}` : "/";
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const all = params.all === "1";
  const below = params.below === "1";
  const threshold = readMatchThreshold();
  const maxAgeHours = readMaxAgeHours();
  const recent = maxAgeHours === 24 ? "posted in the last 24 hours" : `posted in the last ${maxAgeHours} hours`;
  const limit = readDailyLimit();
  const requirePay = readRequirePay();
  const found = await listTodayPostings(getDb(), { all, maxAgeHours, requirePay, minScore: below ? undefined : threshold });
  // The day's best `limit` matches; "all time" and "include below threshold" show everything.
  const items = all || below ? found : found.slice(0, limit);
  const statuses = await applicationStatuses(getDb());
  const what = below ? "ranked" : found.length > items.length ? `best of ${found.length} matches (${threshold}+)` : `matches (${threshold}+)`;

  return (
    <main>
      <header>
        <h1>Today</h1>
        <span className="muted">
          {items.length} {what} {all ? "in total" : recent} ·{" "}
          <Link href={href({ all: !all, below })}>{all ? `last ${maxAgeHours} hours` : "all time"}</Link> ·{" "}
          <Link href={href({ all, below: !below })}>{below ? `only ${threshold}+` : "include below threshold"}</Link>
        </span>
      </header>
      {items.length === 0 ? (
        <p className="muted">
          No {below ? "ranked postings" : `matches at ${threshold} or above`} {all ? "yet" : recent}.
          Run <code>pnpm worker:run</code> to fetch and rank new postings
          {below ? "" : ", or include postings below the threshold"}.
        </p>
      ) : (
        items.map((item) => <Posting key={item.postingId} item={item} status={statuses.get(item.postingId)} />)
      )}
    </main>
  );
}

/** Boards whose terms ask us to name them as the source, next to the link to their listing. */
const VIA: Partial<Record<TodayItem["sourceType"], string>> = {
  remotive: "via Remotive",
  hn_whos_hiring: "via HN Who's Hiring",
  remoteok: "via Remote OK",
  himalayas: "via Himalayas",
  jobicy: "via Jobicy",
};

function ago(d: Date): string {
  const hours = Math.max(0, Math.round((Date.now() - d.getTime()) / 3_600_000));
  if (hours < 1) return "just now";
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function Posting({ item, status }: { item: TodayItem; status?: { status: string; appliedAt: Date | null } }) {
  const { score } = item;
  const local = score.model.startsWith(LOCAL_MODEL_PREFIX);
  const strengths = score.reasons.filter((r) => r.polarity === "strength");
  const gaps = score.reasons.filter((r) => r.polarity === "gap");
  return (
    <article>
      <div className="score" title="Overall fit, 0–100">
        {score.overall}
      </div>
      <div>
        <h2>
          {item.title}{" "}
          <span className={local ? "badge local" : "badge claude"}>{local ? "ranked locally" : "scored by Claude"}</span>
          {status?.status === "applied" && (
            <span className="badge applied">applied{status.appliedAt ? ` ${status.appliedAt.toLocaleDateString()}` : ""}</span>
          )}
        </h2>
        <div className="muted">
          {item.company}
          {item.location ? ` · ${item.location}` : ""}
          {item.alsoPostedIn.length ? ` · also posted in ${item.alsoPostedIn.join(", ")}` : ""}
          {` · ${score.employmentType.replace("_", " ")}`}
          {` · posted ${ago(item.postedAt)}`}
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
          {[...strengths, ...gaps].map((r) => (
            <li key={`${r.polarity}:${r.claim}:${r.postingQuote}`} className={r.polarity}>
              {r.claim} <q>{r.postingQuote}</q>{" "}
              {r.factKeys.length > 0 && <span className="muted">({r.factKeys.join(", ")})</span>}
            </li>
          ))}
        </ul>
        <div>
          <Link className="button primary" href={`/match/${item.postingId}`}>
            {status?.status === "applied" ? "View application" : "Apply"}
          </Link>{" "}
          <a href={item.url} target="_blank" rel="noreferrer" className="muted">
            {VIA[item.sourceType] ? `posting ${VIA[item.sourceType]} ↗` : "posting ↗"}
          </a>
          {item.recommendedResume && <span className="muted"> · use resume: {item.recommendedResume}</span>}
        </div>
        <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.35rem" }}>
          {local ? score.model.slice(LOCAL_MODEL_PREFIX.length) : score.model} · {score.promptVersion}
          {local ? " · free" : score.costUsd !== null ? ` · $${score.costUsd.toFixed(4)}` : ""}
          {score.rejectedReasons.length ? ` · ${score.rejectedReasons.length} reason(s) dropped for bad citations` : ""}
        </div>
      </div>
    </article>
  );
}
