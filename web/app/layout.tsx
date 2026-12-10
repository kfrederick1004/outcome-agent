import { outboxCount } from "@outcome/db";
import Link from "next/link";
import type { ReactNode } from "react";
import { getDb } from "../lib/db";
import "./globals.css";

export const metadata = { title: "Outcome Agent" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const waiting = await outboxCount(getDb());
  return (
    <html lang="en">
      <body>
        <nav className="top">
          <Link href="/">Today</Link>
          <Link href="/outbox">
            Outbox{waiting > 0 && <span className="count">{waiting}</span>}
          </Link>
        </nav>
        {children}
      </body>
    </html>
  );
}
