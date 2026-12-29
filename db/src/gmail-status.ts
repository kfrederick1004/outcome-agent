import { desc } from "drizzle-orm";
import type { Db } from "./client";
import { GMAIL_EXPIRED_HINT } from "./gmail";
import { digests } from "./schema";

/**
 * True when the latest digest failed because the Gmail sign-in expired or was revoked (in
 * Testing mode Google ends it after 7 days). The next successful send clears it.
 */
export async function gmailSignInExpired(db: Db): Promise<boolean> {
  const [last] = await db.select({ status: digests.status, error: digests.error }).from(digests).orderBy(desc(digests.id)).limit(1);
  return last?.status === "failed" && (last.error ?? "").includes(GMAIL_EXPIRED_HINT);
}
