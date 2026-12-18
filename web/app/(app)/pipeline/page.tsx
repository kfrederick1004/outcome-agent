import { APPLICATION_STATUSES, listPipeline, type ApplicationStatus } from "@outcome/db";
import Link from "next/link";
import { getDb } from "../../../lib/db";
import { REPLY_LABEL, STATUS_LABEL } from "../../../lib/labels";
import { StatusSelect } from "./status-select";

export const dynamic = "force-dynamic";

const ORDER: ApplicationStatus[] = ["interviewing", "applied", "opened", "rejected"];
const HINT: Record<ApplicationStatus, string> = {
  interviewing: "A company asked to talk.",
  applied: "You submitted; waiting to hear back.",
  opened: "You opened the form but haven't said you submitted it.",
  rejected: "They passed, or the role closed.",
};
const day = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });

export default async function PipelinePage() {
  const items = await listPipeline(getDb());
  const options = APPLICATION_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }));
  return (
    <main>
      <header>
        <h1>Pipeline</h1>
        <span className="muted">
          {items.length} application{items.length === 1 ? "" : "s"}
        </span>
      </header>
      <p className="muted">
        The inbox watcher moves an application when a reply comes in: an interview request to Interviewing, a rejection to
        Closed. Change a stage yourself if it got one wrong.
      </p>
      {items.length === 0 && (
        <p className="muted">
          Nothing yet. Open a match from <Link href="/">Today</Link> and apply.
        </p>
      )}
      {ORDER.map((status) => {
        const group = items.filter((i) => i.status === status);
        if (!group.length) return null;
        return (
          <section key={status}>
            <h2>
              {STATUS_LABEL[status]} <span className="muted small">{HINT[status]}</span>
            </h2>
            <table className="pipeline">
              <tbody>
                {group.map((i) => (
                  <tr key={i.applicationId}>
                    <td>
                      <Link href={`/match/${i.postingId}`}>{i.title}</Link>
                      <div className="muted small">{i.company}</div>
                    </td>
                    <td className="small">
                      {i.appliedAt ? `Applied ${day(i.appliedAt)}` : `Opened ${day(i.openedAt)}`}
                      {i.emailsSent > 0 && <div className="muted">{i.emailsSent} email{i.emailsSent === 1 ? "" : "s"} sent</div>}
                    </td>
                    <td className="small">
                      {i.lastReply ? (
                        <>
                          <span className={`kind ${i.lastReply.kind}`}>{REPLY_LABEL[i.lastReply.kind]}</span> {day(i.lastReply.at)}
                          <div className="muted">{i.lastReply.from}</div>
                        </>
                      ) : (
                        <span className="muted">No reply yet</span>
                      )}
                    </td>
                    <td className="small">
                      {i.waiting > 0 && (
                        <Link href="/outbox">
                          {i.waiting} to send
                        </Link>
                      )}
                    </td>
                    <td>
                      <StatusSelect applicationId={i.applicationId} status={i.status} options={options} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </main>
  );
}
