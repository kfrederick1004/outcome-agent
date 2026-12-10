"use client";

import type { PacketAnswer } from "@outcome/db";
import { useState, useTransition } from "react";
import { openedApplication, submittedApplication, undoSubmitted } from "./actions";

type Props = {
  postingId: number;
  applyUrl: string;
  /** True when the link goes straight to the form; false when it's the posting page with the form on it. */
  formIsDirect: boolean;
  resume: { id: number; label: string; hasFile: boolean } | null;
  contact: { label: string; value: string }[];
  answers: PacketAnswer[];
  missing: string[];
  status: string | null;
  appliedAt: string | null;
};

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function ApplyPanel(p: Props) {
  const [answers, setAnswers] = useState(p.answers);
  const [pending, startTransition] = useTransition();
  const applied = p.status === "applied";
  const resumeId = p.resume?.id ?? null;

  return (
    <section className="apply-panel">
      <h2>Apply</h2>
      <p className="muted">
        Opens the company&apos;s own application form in a new tab. Copy what you need from here, then submit it there
        yourself. Nothing is sent from this app.
      </p>

      <div className="apply-actions">
        <a
          className="button primary"
          href={p.applyUrl}
          target="_blank"
          rel="noreferrer"
          onClick={() => startTransition(() => openedApplication(p.postingId, resumeId))}
        >
          {p.formIsDirect ? "Open application form ↗" : "Open posting and apply ↗"}
        </a>
        {applied ? (
          <span>
            <strong className="good">Applied</strong>
            {p.appliedAt && <span className="muted"> on {new Date(p.appliedAt).toLocaleDateString()}</span>}{" "}
            <button type="button" className="link" disabled={pending} onClick={() => startTransition(() => undoSubmitted(p.postingId))}>
              undo
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() => startTransition(() => submittedApplication(p.postingId, resumeId, answers))}
          >
            I submitted it
          </button>
        )}
        {p.status === "opened" && !applied && <span className="muted">Form opened; not marked applied yet.</span>}
      </div>

      <h3>Resume</h3>
      {p.resume ? (
        p.resume.hasFile ? (
          <p>
            Use <strong>{p.resume.label}</strong>:{" "}
            <a href={`/resume/${p.resume.id}`} target="_blank" rel="noreferrer">
              open the file
            </a>{" "}
            to download or attach it.
          </p>
        ) : (
          <p>
            Use <strong>{p.resume.label}</strong>. <span className="muted">Add its file: to profile.yaml to download it here.</span>
          </p>
        )
      ) : (
        <p className="muted">No resume versions yet: add resume_versions to profile.yaml.</p>
      )}

      {p.contact.length > 0 && (
        <>
          <h3>Your details</h3>
          <dl className="contact">
            {p.contact.map((c) => (
              <div key={c.label}>
                <dt>{c.label}</dt>
                <dd>
                  {c.value} <CopyButton text={c.value} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {p.missing.length > 0 && (
        <p className="muted">
          Add {p.missing.join(", ")} under <code>applicant:</code> in profile.yaml, then run <code>pnpm db:seed</code>, to
          fill in more of this.
        </p>
      )}

      <h3>Answers {applied ? "you kept" : "(drafts: edit before pasting)"}</h3>
      {answers.map((a, i) => (
        <div key={a.id} className="answer">
          <div className="answer-head">
            <strong>{a.question}</strong> <CopyButton text={a.answer} />
          </div>
          <textarea
            value={a.answer}
            rows={Math.min(12, Math.max(2, a.answer.split("\n").length + 1))}
            readOnly={applied}
            onChange={(e) => setAnswers(answers.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)))}
          />
        </div>
      ))}
    </section>
  );
}
