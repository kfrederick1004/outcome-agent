import { draftLabel, linkedinSearches, listContacts, listOutbox, listReplies, loadRootEnv, readGmailEnv } from "@outcome/db";
import Link from "next/link";
import { getDb } from "../../../lib/db";
import { DraftCard } from "./draft-card";

export const dynamic = "force-dynamic";

export default async function OutboxPage() {
  const db = getDb();
  const drafts = await listOutbox(db);
  const replies = drafts.some((d) => d.kind === "reply") ? new Map((await listReplies(db)).map((r) => [r.id, r])) : new Map();
  loadRootEnv();
  const gmailReady = readGmailEnv(process.env).ok;
  const contactsByPosting = new Map(
    await Promise.all([...new Set(drafts.map((d) => d.postingId))].map(async (id) => [id, await listContacts(db, id)] as const)),
  );

  return (
    <main>
      <header>
        <h1>Outbox</h1>
        <span className="muted">
          {drafts.length} email{drafts.length === 1 ? "" : "s"} waiting for you
        </span>
      </header>
      <p className="muted">
        The agent drafts these after you apply: an introduction to a contact on the posting, follow-ups 5 and 12
        weekdays later if you&apos;ve heard nothing, and replies when a company writes back. Nothing is sent until you
        click Send on it.
        {!gmailReady && " Gmail isn't connected yet, so Send opens a Gmail window to send it yourself (docs/gmail-setup.md connects it)."}
      </p>
      {drafts.length === 0 && (
        <p className="muted">
          Nothing to send. Drafts appear here after you mark a job applied on its <Link href="/">match page</Link>.
        </p>
      )}
      {drafts.map((d) => (
        <DraftCard
          key={d.id}
          draft={{
            id: d.id,
            label: draftLabel(d),
            toEmail: d.toEmail,
            toName: d.toName,
            subject: d.subject,
            body: d.body,
            error: d.error,
            postingId: d.postingId,
            title: d.title,
            company: d.company,
          }}
          answering={(() => {
            const r = d.kind === "reply" ? replies.get(d.sequence) : undefined;
            return r ? { from: r.fromName ? `${r.fromName} <${r.fromEmail}>` : r.fromEmail, subject: r.subject, text: r.text } : null;
          })()}
          contacts={(contactsByPosting.get(d.postingId) ?? []).filter((c) => c.email).map((c) => ({ name: c.name, email: c.email!, note: c.note }))}
          linkedin={linkedinSearches(d.company)}
          gmailReady={gmailReady}
        />
      ))}
    </main>
  );
}
