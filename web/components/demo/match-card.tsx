"use client";

import type { Draft, JobPosting, MatchResult, Profile } from "@outcome/core";
import { useState } from "react";
import { postJson } from "../../lib/post-json";

export type Origin = "cache" | "claude" | "keyword" | "template";
export type Result = { job: JobPosting; match: MatchResult; origin: Origin; draft?: Draft };

const VERDICT = { strong: "Strong match", partial: "Partial match", none: "Not a match" } as const;
const TYPE = { full_time: "Full-time", contract: "Contract", part_time: "Part-time", unknown: null } as const;

export function engineLabel(engine: string, origin?: Origin): string {
  const base = engine.startsWith("claude:")
    ? `Claude (${engine.slice(7)})`
    : engine === "keyword"
      ? "keyword engine"
      : engine === "template"
        ? "template"
        : engine;
  return origin === "cache" ? `${base}, precomputed` : base;
}

export function pay(job: JobPosting): string | null {
  if (!job.salary) return null;
  const { min, max, period } = job.salary;
  return period === "hour" ? `$${min}–$${max}/hr` : `$${Math.round(min / 1000)}k–$${Math.round(max / 1000)}k`;
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="button ghost small"
      onClick={async () => {
        await navigator.clipboard?.writeText(text).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function MatchCard({
  result,
  profile,
  profileId,
  decision,
  onDecide,
}: {
  result: Result;
  profile: Profile;
  profileId?: string;
  decision: "approved" | "rejected" | null;
  onDecide: (status: "approved" | "rejected" | null, draft?: Draft) => void;
}) {
  const { job, match } = result;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ draft: Draft; origin: Origin; notice?: string } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `job-${job.id}`;

  async function loadDraft() {
    setDrafting(true);
    setError(null);
    try {
      setDraft(await postJson("/api/demo/draft", { profileId, profile, job, match }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDrafting(false);
    }
  }

  const meta = [job.company, job.location, TYPE[job.employmentType], pay(job)].filter(Boolean).join(" · ");
  return (
    <article className={`card match ${match.verdict}${decision ? ` ${decision}` : ""}`} data-testid="match-card" data-job={job.id} data-verdict={match.verdict}>
      <div className="match-head">
        <div className={`score ${match.verdict}`}>
          {match.score}
          <span className="sr-only"> out of 100</span>
        </div>
        <div className="match-title">
          <h3>{job.title}</h3>
          <p className="muted small">{meta}</p>
          <p className="small">
            <span className={`verdict ${match.verdict}`}>{VERDICT[match.verdict]}</span> {match.summary}
          </p>
        </div>
        <div className="match-actions">
          {decision ? (
            <>
              <span className={`status ${decision}`} data-testid="decision">
                {decision === "approved" ? "Approved" : "Rejected"}
              </span>
              <button type="button" className="button ghost small" onClick={() => onDecide(null)}>
                Undo
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button primary small" onClick={() => onDecide("approved", draft?.draft)} data-testid="approve">
                Approve
              </button>
              <button type="button" className="button small" onClick={() => onDecide("rejected")} data-testid="reject">
                Reject
              </button>
            </>
          )}
        </div>
      </div>

      <button type="button" className="disclose" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} data-testid="details">
        {open ? "Hide details" : "Why this score, and the draft"}
      </button>

      {open && (
        <div id={id} className="match-body">
          <div className="cols">
            <div>
              <h4>What fits</h4>
              {match.met.length === 0 ? (
                <p className="muted small">Nothing in the profile meets this posting's requirements.</p>
              ) : (
                <ul className="evidence" data-testid="met">
                  {match.met.map((m) => (
                    <li key={m.requirement}>
                      <q>{m.requirement}</q>
                      <span>
                        {m.evidence}
                        {m.experience && <em> · {m.experience}</em>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4>What's missing</h4>
              {match.missing.length === 0 ? (
                <p className="muted small">Nothing: every listed requirement has evidence.</p>
              ) : (
                <ul className="evidence gaps" data-testid="missing">
                  {match.missing.map((m) => (
                    <li key={m.requirement}>
                      <q>{m.requirement}</q>
                      {m.note && <span>{m.note}</span>}
                    </li>
                  ))}
                </ul>
              )}
              {match.notes.length > 0 && (
                <>
                  <h4>Location, pay and type</h4>
                  <ul className="notes">
                    {match.notes.map((n) => (
                      <li key={n.text} className={n.ok ? "ok" : "warn"}>
                        {n.text}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>
          <p className="muted small">Scored by the {engineLabel(match.engine, result.origin)}.</p>

          <div className="draft">
            <div className="draft-head">
              <h4>Outreach draft</h4>
              {!draft && (
                <button type="button" className="button small" onClick={loadDraft} disabled={drafting} data-testid="draft">
                  {drafting ? "Drafting…" : "Draft outreach and resume bullets"}
                </button>
              )}
            </div>
            {error && <p className="alert error">{error}</p>}
            {draft && (
              <div data-testid="draft-body">
                {draft.notice && <p className="alert info small">{draft.notice}</p>}
                <dl className="email">
                  <dt>To</dt>
                  <dd>{draft.draft.to ? `${draft.draft.to.name}, ${draft.draft.to.title} (named on the posting)` : "Hiring team (no contact named on the posting)"}</dd>
                  <dt>Subject</dt>
                  <dd>{draft.draft.subject}</dd>
                </dl>
                <pre className="email-body">{draft.draft.body}</pre>
                <div className="row">
                  <Copy text={`${draft.draft.subject}\n\n${draft.draft.body}`} label="Copy email" />
                  <span className="muted small">Not sent. You'd review it and send it yourself.</span>
                </div>
                <h4>Resume bullets for this job</h4>
                <ul className="bullets" data-testid="bullets">
                  {draft.draft.bullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
                <div className="row">
                  <Copy text={draft.draft.bullets.map((b) => `• ${b}`).join("\n")} label="Copy bullets" />
                  <span className="muted small">Drafted by the {engineLabel(draft.draft.engine, draft.origin)}.</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
