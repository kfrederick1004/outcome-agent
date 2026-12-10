import { randomUUID } from "node:crypto";
import { z } from "zod";
/** fetch, or a stand-in for tests. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Gmail access. Two send paths, nothing else:
 * - `sendToSelf` for the morning digest: the recipient is always the address you signed in
 *   with, never a parameter.
 * - `createGmailDraftSender` for an outreach or follow-up draft you clicked Send on in the
 *   Outbox. Nothing sends to anyone else on a schedule or without that click. See CLAUDE.md.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/**
 * Send mail as you (the digest, and drafts you click Send on), read mail so the inbox watcher can
 * see replies to your applications, plus your address so the digest knows where to go. Read-only:
 * nothing here can delete, label or change your mail.
 */
export const GMAIL_SCOPES = ["openid", "email", GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE];

/** The text every expired or revoked sign-in error carries; the review app looks for it. */
export const GMAIL_EXPIRED_HINT = "The Gmail sign-in has expired or was revoked: run `pnpm gmail:auth` again.";

export type GmailEnv = { clientId: string; clientSecret: string; refreshToken: string; address: string };

/** Gmail settings from .env, or the names of the ones missing. */
export function readGmailEnv(env: NodeJS.ProcessEnv): { ok: true; value: GmailEnv } | { ok: false; missing: string[] } {
  const names = {
    clientId: "GMAIL_CLIENT_ID",
    clientSecret: "GMAIL_CLIENT_SECRET",
    refreshToken: "GMAIL_REFRESH_TOKEN",
    address: "GMAIL_ADDRESS",
  } as const;
  const missing = Object.values(names).filter((n) => !env[n]?.trim());
  if (missing.length) return { ok: false, missing };
  const get = (k: keyof typeof names) => env[names[k]]!.trim();
  return {
    ok: true,
    value: { clientId: get("clientId"), clientSecret: get("clientSecret"), refreshToken: get("refreshToken"), address: get("address") },
  };
}

export class GmailError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GmailError";
  }
}

const TokenSchema = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  id_token: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

async function tokenRequest(body: Record<string, string>, fetchFn: FetchFn): Promise<z.infer<typeof TokenSchema>> {
  const res = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json as { error?: string; error_description?: string }) ?? {};
    const hint =
      err.error === "invalid_grant"
        ? ` ${GMAIL_EXPIRED_HINT}`
        : "";
    throw new GmailError(`Google token request failed (HTTP ${res.status}): ${err.error_description ?? err.error ?? "unknown error"}.${hint}`, res.status);
  }
  const parsed = TokenSchema.safeParse(json);
  if (!parsed.success) throw new GmailError("Google token response has an unexpected shape");
  return parsed.data;
}

export function authUrl(opts: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const q = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline", // a refresh token, so the 6 AM run works without you
    prompt: "consent",
    state: opts.state,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${GOOGLE_AUTH_URL}?${q}`;
}

/** Trades the browser's one-time code for a refresh token and the signed-in address. */
export async function exchangeCode(
  opts: { clientId: string; clientSecret: string; code: string; redirectUri: string; codeVerifier: string },
  fetchFn: FetchFn = fetch,
): Promise<{ refreshToken: string; address: string; scopes: string[] }> {
  const t = await tokenRequest(
    {
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      code: opts.code,
      redirect_uri: opts.redirectUri,
      code_verifier: opts.codeVerifier,
      grant_type: "authorization_code",
    },
    fetchFn,
  );
  if (!t.refresh_token) throw new GmailError("Google returned no refresh token. Run `pnpm gmail:auth` again.");
  const address = t.id_token ? emailFromIdToken(t.id_token) : null;
  if (!address) throw new GmailError("Google didn't say which address you signed in with.");
  return { refreshToken: t.refresh_token, address, scopes: t.scope ? t.scope.split(/\s+/) : [] };
}

/** The `email` claim of a Google ID token. It came straight from Google's token endpoint over TLS. */
export function emailFromIdToken(idToken: string): string | null {
  const payload = idToken.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" ? claims.email : null;
  } catch {
    return null;
  }
}

/** Encodes a header value that may contain non-ASCII text (RFC 2047). */
function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** A multipart/alternative message with plain-text and HTML parts. */
export function buildMime(opts: { from: string; to: string; subject: string; text: string; html: string }): string {
  const boundary = `outcome-${randomUUID()}`;
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  return [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(opts.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(opts.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export type SelfMailer = {
  /** The only address this can send to: the one you signed in with. */
  address: string;
  sendToSelf(message: { subject: string; text: string; html: string }): Promise<{ id: string }>;
};

export function createGmailSelfMailer(env: GmailEnv, fetchFn: FetchFn = fetch): SelfMailer {
  return {
    address: env.address,
    async sendToSelf({ subject, text, html }) {
      const token = await tokenRequest(
        {
          client_id: env.clientId,
          client_secret: env.clientSecret,
          refresh_token: env.refreshToken,
          grant_type: "refresh_token",
        },
        fetchFn,
      );
      const raw = Buffer.from(buildMime({ from: env.address, to: env.address, subject, text, html }), "utf8").toString("base64url");
      const res = await fetchFn(GMAIL_SEND_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ raw }),
        signal: AbortSignal.timeout(30_000),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (!res.ok || !json.id) {
        throw new GmailError(`Gmail send failed (HTTP ${res.status}): ${json.error?.message ?? "no message id"}`, res.status);
      }
      return { id: json.id };
    },
  };
}

/** A plain-text message, for emails to other people (outreach and follow-ups). */
export function buildPlainMime(opts: { from: string; to: string; subject: string; text: string }): string {
  return [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(opts.text, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n"),
    "",
  ].join("\r\n");
}

export type DraftSender = {
  address: string;
  /**
   * Sends one email you approved. Only the Outbox's Send button calls this, for one draft you
   * clicked Send on (see sendDraft in outreach.ts). `threadId` keeps a follow-up in the same thread.
   */
  send(message: { to: string; subject: string; text: string; threadId?: string | null }): Promise<{ id: string; threadId: string | null }>;
};

export function createGmailDraftSender(env: GmailEnv, fetchFn: FetchFn = fetch): DraftSender {
  return {
    address: env.address,
    async send({ to, subject, text, threadId }) {
      const token = await tokenRequest(
        { client_id: env.clientId, client_secret: env.clientSecret, refresh_token: env.refreshToken, grant_type: "refresh_token" },
        fetchFn,
      );
      const raw = Buffer.from(buildPlainMime({ from: env.address, to, subject, text }), "utf8").toString("base64url");
      const res = await fetchFn(GMAIL_SEND_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
        body: JSON.stringify(threadId ? { raw, threadId } : { raw }),
        signal: AbortSignal.timeout(30_000),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; threadId?: string; error?: { message?: string } };
      if (!res.ok || !json.id) {
        throw new GmailError(`Gmail send failed (HTTP ${res.status}): ${json.error?.message ?? "no message id"}`, res.status);
      }
      return { id: json.id, threadId: json.threadId ?? null };
    },
  };
}
