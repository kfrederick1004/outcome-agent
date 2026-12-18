"use client";

import type { JobPosting, MatchResult, Profile } from "@outcome/core";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDemoState } from "../../lib/demo-store";
import { postJson } from "../../lib/post-json";
import { MatchCard, type Result } from "./match-card";
import { ProfileSummary } from "./profile-summary";

export type SampleOption = { id: string; label: string; profile: Profile };

type MatchResponse = { results: Result[]; notice?: string };

const money = (p: Profile) =>
  p.salaryFloor.annualUsd
    ? `$${Math.round(p.salaryFloor.annualUsd / 1000)}k+`
    : p.salaryFloor.hourlyUsd
      ? `$${p.salaryFloor.hourlyUsd}/hr+`
      : "No floor";
const remoteLabel = { only: "Remote only", preferred: "Remote preferred", open: "Remote or on-site", no: "On-site" } as const;

export function DemoFlow({ samples, sampleJobCount }: { samples: SampleOption[]; sampleJobCount: number }) {
  const { state, ready, update } = useDemoState();
  const profile = state.profile;
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeText, setResumeText] = useState("");
  const [jobMode, setJobMode] = useState<"sample" | "pasted">("sample");
  const [pasteUrl, setPasteUrl] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState<null | "resume" | "match">(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const resultsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (results && resultsRef.current) resultsRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [results]);

  function choose(id: string | undefined, p: Profile) {
    update((s) => ({ ...s, profileId: id, profile: p }));
    setResults(null);
    setNotice(null);
    setError(null);
  }

  async function buildProfile() {
    setBusy("resume");
    setError(null);
    try {
      const r = await postJson<{ profile: Profile; origin: string; notice?: string }>("/api/demo/profile", { text: resumeText });
      choose(undefined, r.profile);
      setNotice(r.notice ?? null);
      setResumeOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function findMatches() {
    if (!profile) return;
    setBusy("match");
    setError(null);
    setShowAll(false);
    try {
      const jobs = jobMode === "sample" ? { kind: "sample" } : { kind: "pasted", url: pasteUrl.trim() || undefined, text: pasteText.trim() || undefined };
      const r = await postJson<MatchResponse>("/api/demo/match", { profileId: state.profileId, profile, jobs });
      setResults([...r.results].sort((a, b) => b.match.score - a.match.score));
      setNotice(r.notice ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const fits = useMemo(() => (results ?? []).filter((r) => r.match.verdict !== "none"), [results]);
  const rest = useMemo(() => (results ?? []).filter((r) => r.match.verdict === "none"), [results]);
  const shown = results && (showAll || fits.length === 0 ? results : fits);
  const approved = Object.values(state.decisions).filter((d) => d.status === "approved").length;

  function decide(job: JobPosting, match: MatchResult, status: "approved" | "rejected" | null, draft?: Result["draft"]) {
    update((s) => {
      const decisions = { ...s.decisions };
      if (status === null) delete decisions[job.id];
      else decisions[job.id] = { status, job, match, draft, decidedAt: new Date().toISOString() };
      return { ...s, decisions };
    });
  }

  return (
    <div className="wrap flow">
      <header className="page-head">
        <h1>Try Outcome Agent</h1>
        <p className="muted">
          Pick who's searching, choose some jobs, and see how each one fits, with the reasons. Approve the ones you'd pursue; they go to
          your tracker and your morning email.
        </p>
      </header>

      <section className="panel" aria-labelledby="step-profile">
        <h2 id="step-profile">
          <span className="num">1</span> Who's searching?
        </h2>
        {profile && !resumeOpen ? (
          <ProfileSummary profile={profile} sample={state.profileId ? samples.find((s) => s.id === state.profileId)?.label : undefined} onChange={() => update((s) => ({ ...s, profile: undefined, profileId: undefined }))} />
        ) : (
          <>
            <div className="grid profiles" role="list">
              {samples.map((s) => (
                <button
                  type="button"
                  role="listitem"
                  key={s.id}
                  className="card choose"
                  data-testid={`profile-${s.id}`}
                  onClick={() => choose(s.id, s.profile)}
                  disabled={!ready}
                >
                  <span className="tag">{s.label}</span>
                  <strong>{s.profile.name}</strong>
                  <span className="muted">{s.profile.headline}</span>
                  <span className="facts">
                    {remoteLabel[s.profile.locations.remote]} · {money(s.profile)} · {s.profile.employmentTypes.map((t) => t.replace("_", "-")).join(", ")}
                  </span>
                </button>
              ))}
              <button type="button" role="listitem" className="card choose dashed" data-testid="profile-paste" onClick={() => setResumeOpen(true)}>
                <span className="tag">Your own</span>
                <strong>Paste a resume</strong>
                <span className="muted">Plain text works best. It becomes a profile in your browser; it isn't stored.</span>
              </button>
            </div>
            {resumeOpen && (
              <div className="paste">
                <label htmlFor="resume">Your resume (plain text)</label>
                <textarea
                  id="resume"
                  rows={10}
                  value={resumeText}
                  maxLength={12000}
                  onChange={(e) => setResumeText(e.target.value)}
                  placeholder={"Jane Doe\n\nSenior Engineer at Acme, Jan 2021 – Present\n- Built …"}
                />
                <div className="row">
                  <button type="button" className="button primary" onClick={buildProfile} disabled={busy !== null || resumeText.trim().length < 200} data-testid="build-profile">
                    {busy === "resume" ? "Reading your resume…" : "Build my profile"}
                  </button>
                  <button type="button" className="button ghost" onClick={() => setResumeOpen(false)}>
                    Cancel
                  </button>
                  <span className="muted small">{resumeText.length.toLocaleString()} / 12,000 characters</span>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <section className={`panel${profile ? "" : " disabled"}`} aria-labelledby="step-jobs">
        <h2 id="step-jobs">
          <span className="num">2</span> Which jobs?
        </h2>
        <div className="segmented" role="radiogroup" aria-label="Job source">
          <button type="button" role="radio" aria-checked={jobMode === "sample"} onClick={() => setJobMode("sample")} data-testid="jobs-sample">
            {sampleJobCount} sample postings
          </button>
          <button type="button" role="radio" aria-checked={jobMode === "pasted"} onClick={() => setJobMode("pasted")} data-testid="jobs-pasted">
            Paste a job
          </button>
        </div>
        {jobMode === "sample" ? (
          <p className="muted">Fictional postings across engineering, design, data and sales, so you can see strong, partial and non-matches.</p>
        ) : (
          <div className="paste">
            <label htmlFor="job-url">Job link (Greenhouse, Lever, Ashby or a company careers page)</label>
            <input id="job-url" type="url" inputMode="url" placeholder="https://jobs.lever.co/company/…" value={pasteUrl} onChange={(e) => setPasteUrl(e.target.value)} />
            <label htmlFor="job-text">Or paste the posting text (needed for LinkedIn, which isn't read automatically)</label>
            <textarea id="job-text" rows={6} maxLength={15000} value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder="Job title, then the description and requirements" />
          </div>
        )}
        <div className="row">
          <button
            type="button"
            className="button primary"
            onClick={findMatches}
            disabled={!profile || busy !== null || (jobMode === "pasted" && !pasteUrl.trim() && pasteText.trim().length < 80)}
            data-testid="find-matches"
          >
            {busy === "match" ? "Matching…" : "Find matches"}
          </button>
          {!profile && <span className="muted small">Choose a profile first.</span>}
        </div>
      </section>

      <div aria-live="polite" className="live">
        {error && (
          <p className="alert error" role="alert" data-testid="error">
            {error}
          </p>
        )}
        {notice && <p className="alert info">{notice}</p>}
      </div>

      {results && profile && (
        <section className="panel results" aria-labelledby="step-results" ref={resultsRef} data-testid="results">
          <div className="results-head">
            <h2 id="step-results">
              <span className="num">3</span> {fits.length} of {results.length} fit
            </h2>
            {approved > 0 && (
              <Link className="button" href="/demo/tracker" data-testid="go-tracker">
                Tracker ({approved}) →
              </Link>
            )}
          </div>
          <div className="stack">
            {shown!.map((r) => (
              <MatchCard
                key={r.job.id}
                result={r}
                profile={profile}
                profileId={state.profileId}
                decision={state.decisions[r.job.id]?.status ?? null}
                onDecide={(status, draft) => decide(r.job, r.match, status, draft)}
              />
            ))}
          </div>
          {!showAll && rest.length > 0 && fits.length > 0 && (
            <button type="button" className="button ghost wide" onClick={() => setShowAll(true)} data-testid="show-all">
              Show the {rest.length} that don't fit, and why
            </button>
          )}
        </section>
      )}
    </div>
  );
}
