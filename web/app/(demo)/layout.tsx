import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { TrackerLink } from "../../components/demo/tracker-count";
import { REPO_URL } from "../../lib/site";
import "./demo.css";

export const metadata: Metadata = {
  title: "Outcome Agent: an AI job-search agent with a human in the loop",
  description:
    "Outcome Agent matches job postings to your experience, explains every score, drafts the outreach, and waits for your approval before anything is sent.",
  openGraph: {
    title: "Outcome Agent",
    description: "An AI job-search agent that does the legwork and leaves every decision to you.",
    url: "https://outcomeagent.app",
    type: "website",
  },
};

export default function DemoLayout({ children }: { children: ReactNode }) {
  const home = process.env.OUTCOME_MODE === "demo" ? "/" : "/welcome";
  return (
    <html lang="en">
      <body className="demo">
        <a className="skip" href="#main">
          Skip to content
        </a>
        <header className="site">
          <div className="wrap bar">
            <Link href={home} className="brand" aria-label="Outcome Agent home">
              <span className="mark" aria-hidden="true">
                OA
              </span>
              Outcome Agent
            </Link>
            <nav aria-label="Main">
              <Link href="/demo">Demo</Link>
              <TrackerLink />
              <a href={REPO_URL} rel="noreferrer">
                GitHub
              </a>
            </nav>
          </div>
        </header>
        <main id="main">{children}</main>
        <footer className="site">
          <div className="wrap">
            <p>
              Demo data is fictional: the people, companies and contacts are made up. The demo never sends email and never applies
              anywhere; your choices stay in this browser.
            </p>
            <p>
              <a href={REPO_URL} rel="noreferrer">
                Source on GitHub
              </a>{" "}
              · TypeScript, Next.js, Postgres and the Claude API
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
