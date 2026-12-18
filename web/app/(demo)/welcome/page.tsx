import Link from "next/link";
import { REPO_URL } from "../../../lib/site";

const STEPS = [
  {
    n: "1",
    title: "Match",
    body: "Every posting is scored against your experience. Each score shows which of your jobs meets which requirement, and what's missing.",
  },
  {
    n: "2",
    title: "Draft",
    body: "For the roles worth pursuing, it drafts a short email to the contact the posting names, and rewrites your resume bullets for that job.",
  },
  {
    n: "3",
    title: "You decide",
    body: "Approve or reject each match. Nothing is sent and nothing is applied for until you click. A morning email lists what's new.",
  },
];

export default function Welcome() {
  return (
    <>
      <section className="hero wrap">
        <p className="eyebrow">AI job-search agent · human in the loop</p>
        <h1>
          Outcome Agent finds the jobs that fit you, shows its reasoning, and drafts the outreach, then waits for your
          approval.
        </h1>
        <div className="actions">
          <Link className="button primary" href="/demo" data-testid="try-demo">
            Try the demo
          </Link>
          <a className="button" href={REPO_URL} rel="noreferrer">
            View the code
          </a>
        </div>
        <p className="muted small">No sign-up. Pick a sample person or paste your own resume. Nothing is ever sent.</p>
      </section>

      <section className="wrap steps" aria-label="How it works">
        {STEPS.map((s) => (
          <div className="card step" key={s.n}>
            <span className="step-n" aria-hidden="true">
              {s.n}
            </span>
            <h2>{s.title}</h2>
            <p>{s.body}</p>
          </div>
        ))}
      </section>

      <section className="wrap split">
        <div>
          <h2>Built to be trusted with a job search</h2>
          <ul className="checks">
            <li>Never sends an email or submits an application on its own.</li>
            <li>Never scrapes LinkedIn. It reads public job-board APIs (Greenhouse, Lever, Ashby) and links you paste.</li>
            <li>Your profile is data in a file you own, not code. Contact details never go to the model.</li>
            <li>Every score cites its evidence, so you can check it instead of trusting it.</li>
          </ul>
        </div>
        <div>
          <h2>How it runs</h2>
          <ul className="checks">
            <li>Self-hosted, it runs daily: it pulls postings from job boards, ranks them on your machine for free, and has Claude review the best ones.</li>
            <li>A cheaper Claude model matches; a stronger one drafts. Both are set in one settings file.</li>
            <li>Typechecked, linted and tested in CI, with an eval set that grades every match engine.</li>
          </ul>
          <Link className="button" href="/demo">
            See it work
          </Link>
        </div>
      </section>
    </>
  );
}
