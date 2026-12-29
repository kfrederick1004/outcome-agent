import { gmailSignInExpired, outboxCount } from "@outcome/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { getDb } from "../../lib/db";
import "./globals.css";

export const metadata = { title: "Outcome Agent" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The review app has no login: it must never render on the public demo deployment.
  if (process.env.OUTCOME_MODE === "demo") notFound();
  const db = getDb();
  const [waiting, expired] = await Promise.all([outboxCount(db), gmailSignInExpired(db)]);
  return (
    <html lang="en">
      <body>
        <nav className="top">
          <Link href="/">Today</Link>
          <Link href="/pipeline">Pipeline</Link>
          <Link href="/outbox">
            Outbox{waiting > 0 && <span className="count">{waiting}</span>}
          </Link>
          <Link href="/demo">Demo</Link>
        </nav>
        {expired && (
          <p className="banner">
            Gmail sign-in expired, so this morning&apos;s email didn&apos;t go out. Run <code>pnpm gmail:auth</code> in the
            project folder to sign in again (about 30 seconds).
          </p>
        )}
        {children}
      </body>
    </html>
  );
}
