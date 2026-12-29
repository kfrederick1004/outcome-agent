"use client";

import type { DigestEmail } from "@outcome/core";
import Link from "next/link";
import { useState } from "react";
import { useDemoState } from "../../lib/demo-store";
import { postJson } from "../../lib/post-json";
import { pay } from "./match-card";

export function Tracker() {
  const { state, ready, update } = useDemoState();
  const [preview, setPreview] = useState<DigestEmail | null>(null);
  const [view, setView] = useState<"html" | "text">("html");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = Object.values(state.decisions).sort((a, b) => b.match.score - a.match.score);
  const approved = all.filter((d) => d.status === "approved");
  const rejected = all.filter((d) => d.status === "rejected");

  async function previewDigest() {
    setBusy(true);
    setError(null);
    try {
      setPreview(await postJson<DigestEmail>("/api/demo/digest", { items: approved.map(({ job, match }) => ({ job, match })) }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const remove = (id: string) =>
    update((s) => {
      const decisions = { ...s.decisions };
      delete decisions[id];
      return { ...s, decisions };
    });

  return (
    <div className="wrap flow">
      <header className="page-head">
        <h1>Tracker</h1>
        <p className="muted">Jobs you approved, ready for you to apply. Self-hosted, this is the Pipeline page, and the morning email lists new matches.</p>
      </header>

      {!ready ? null : approved.length === 0 ? (
        <section className="panel empty" data-testid="tracker-empty">
          <p>No approved jobs yet.</p>
          <Link className="button primary" href="/demo">
            Find some matches
          </Link>
        </section>
      ) : (
        <section className="panel">
          <table className="tracker" data-testid="tracker-table">
            <thead>
              <tr>
                <th scope="col">Score</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {approved.map((d) => (
                <tr key={d.job.id} id={d.job.id} data-testid="tracker-row">
                  <td>
                    <span className={`score sm ${d.match.verdict}`}>{d.match.score}</span>
                  </td>
                  <td>
                    <strong>{d.job.title}</strong>
                    <div className="muted small">{[d.job.company, d.job.location, pay(d.job)].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td>
                    <span className="status approved">Ready to apply</span>
                    <div className="muted small">{d.draft ? "Outreach drafted" : "No draft yet"}</div>
                  </td>
                  <td className="right">
                    <button type="button" className="button ghost small" onClick={() => remove(d.job.id)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rejected.length > 0 && <p className="muted small">{rejected.length} rejected and hidden. They won't come back in your morning email.</p>}
          <div className="row">
            <button type="button" className="button primary" onClick={previewDigest} disabled={busy} data-testid="preview-digest">
              {busy ? "Rendering…" : "Preview my morning email"}
            </button>
            <span className="muted small">Shown here, never sent.</span>
          </div>
          {error && <p className="alert error">{error}</p>}
        </section>
      )}

      {preview && (
        <section className="panel" aria-labelledby="digest-title" data-testid="digest-preview">
          <div className="results-head">
            <h2 id="digest-title">Morning email preview</h2>
            <fieldset className="segmented">
          <legend className="sr-only">Email format</legend>
              <button type="button" aria-pressed={view === "html"} onClick={() => setView("html")}>
                Email
              </button>
              <button type="button" aria-pressed={view === "text"} onClick={() => setView("text")}>
                Plain text
              </button>
            </fieldset>
          </div>
          <dl className="email">
            <dt>To</dt>
            <dd>you (self-hosted, this goes only to your own address)</dd>
            <dt>Subject</dt>
            <dd data-testid="digest-subject">{preview.subject}</dd>
          </dl>
          {view === "html" ? (
            <iframe className="digest-frame" title="Morning email" srcDoc={preview.html} sandbox="" />
          ) : (
            <pre className="email-body">{preview.text}</pre>
          )}
          <p className="muted small">The same renderer as the real Gmail digest, from the same code. The demo has no email sender at all.</p>
        </section>
      )}
    </div>
  );
}
