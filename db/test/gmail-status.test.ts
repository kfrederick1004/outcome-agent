import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GMAIL_EXPIRED_HINT, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, authUrl, digests, gmailSignInExpired, type Db } from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => ({ db, close } = await createTestDb()));
afterEach(() => close());

const base = { recipient: "me@example.com", subject: "s", threshold: 60 };

describe("gmailSignInExpired", () => {
  it("is false with no digests", async () => {
    expect(await gmailSignInExpired(db)).toBe(false);
  });

  it("is true when the latest digest failed on an expired sign-in", async () => {
    await db.insert(digests).values({ ...base, status: "sent" });
    await db.insert(digests).values({ ...base, status: "failed", error: `Google token request failed (HTTP 400): Token has been expired or revoked.. ${GMAIL_EXPIRED_HINT}` });
    expect(await gmailSignInExpired(db)).toBe(true);
  });

  it("is false for other failures, and once a later digest is sent", async () => {
    await db.insert(digests).values({ ...base, status: "failed", error: "Gmail send failed (HTTP 500): backend error" });
    expect(await gmailSignInExpired(db)).toBe(false);
    await db.insert(digests).values({ ...base, status: "failed", error: GMAIL_EXPIRED_HINT });
    await db.insert(digests).values({ ...base, status: "sent" });
    expect(await gmailSignInExpired(db)).toBe(false);
  });
});

describe("authUrl", () => {
  it("asks to send and to read, nothing broader", () => {
    const scopes = new URL(authUrl({ clientId: "c", redirectUri: "http://127.0.0.1/callback", state: "s", codeChallenge: "x" })).searchParams
      .get("scope")!
      .split(" ");
    expect(scopes).toEqual(["openid", "email", GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE]);
    expect(scopes.some((s) => s.endsWith("gmail.modify") || s === "https://mail.google.com/")).toBe(false);
  });
});
