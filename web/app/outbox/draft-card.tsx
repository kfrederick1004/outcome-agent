"use client";

import { useState, useTransition } from "react";
import { discard, saveDraft, sendNow, sentManually, type ActionResult } from "./actions";

type Props = {
  draft: {
    id: number;
    kind: string;
    sequence: number;
    toEmail: string | null;
    toName: string | null;
    subject: string;
    body: string;
    error: string | null;
    postingId: number;
    title: string;
    company: string;
  };
  contacts: { name: string | null; email: string; note: string | null }[];
  linkedin: { label: string; url: string }[];
  gmailReady: boolean;
};

function composeUrl(to: string, subject: string, body: string) {
  const q = new URLSearchParams({ view: "cm", fs: "1", to, su: subject, body });
  return `https://mail.google.com/mail/?${q}`;
}

export function DraftCard({ draft, contacts, linkedin, gmailReady }: Props) {
  const [to, setTo] = useState(draft.toEmail ?? "");
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [error, setError] = useState(draft.error);
  const [opened, setOpened] = useState(false);
  const [pending, startTransition] = useTransition();
  const edit = () => ({ toEmail: to.trim() || null, subject, body });
  const act = (fn: () => Promise<ActionResult>) =>
    startTransition(async () => {
      const r = await fn();
      setError(r.ok ? null : r.error);
    });

  const label = draft.kind === "outreach" ? "Outreach" : `Follow-up ${draft.sequence}`;
  return (
    <article className="draft">
      <div className="badge">{label}</div>
      <div>
        <h2>
          <a href={`/match/${draft.postingId}`}>{draft.title}</a> <span className="muted">at {draft.company}</span>
        </h2>
        <label className="field">
          To
          <input type="email" value={to} placeholder="name@company.com" onChange={(e) => setTo(e.target.value)} />
        </label>
        {contacts.length > 0 && (
          <div className="muted small">
            From the posting:{" "}
            {contacts.map((c) => (
              <button key={c.email} type="button" className="link" onClick={() => setTo(c.email)} title={c.note ?? ""}>
                {c.name ? `${c.name} <${c.email}>` : c.email}
              </button>
            ))}
          </div>
        )}
        {!to && (
          <div className="muted small">
            No contact on the posting. Find one yourself:{" "}
            {linkedin.map((l, i) => (
              <span key={l.url}>
                {i > 0 && " · "}
                <a href={l.url} target="_blank" rel="noreferrer">
                  {l.label} ↗
                </a>
              </span>
            ))}
          </div>
        )}
        <label className="field">
          Subject
          <input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <textarea value={body} rows={Math.min(18, body.split("\n").length + 2)} onChange={(e) => setBody(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <div className="apply-actions">
          {gmailReady ? (
            <button type="button" className="button primary" disabled={pending || !to} onClick={() => act(() => sendNow(draft.id, edit()))}>
              Send
            </button>
          ) : opened ? (
            <button type="button" className="button primary" disabled={pending} onClick={() => act(() => sentManually(draft.id, edit()))}>
              I sent it
            </button>
          ) : (
            <a
              className="button primary"
              href={composeUrl(to, subject, body)}
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpened(true)}
            >
              Open in Gmail ↗
            </a>
          )}
          <button type="button" className="button" disabled={pending} onClick={() => act(() => saveDraft(draft.id, edit()))}>
            Save
          </button>
          <button type="button" className="link" disabled={pending} onClick={() => act(() => discard(draft.id))}>
            Discard
          </button>
        </div>
      </div>
    </article>
  );
}
