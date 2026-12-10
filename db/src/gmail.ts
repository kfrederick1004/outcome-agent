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
export function buildPlainMime(opts: { from: string; to: string; subject: string; text: string; inReplyTo?: string | null }): string {
  const header = (v: string) => v.replace(/[\r\n]+/g, " ").trim();
  return [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    // Ties a reply to the email it answers, so it lands in the same conversation for both of you.
    ...(opts.inReplyTo ? [`In-Reply-To: ${header(opts.inReplyTo)}`, `References: ${header(opts.inReplyTo)}`] : []),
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
  send(message: {
    to: string;
    subject: string;
    text: string;
    threadId?: string | null;
    inReplyTo?: string | null;
  }): Promise<{ id: string; threadId: string | null }>;
};

export function createGmailDraftSender(env: GmailEnv, fetchFn: FetchFn = fetch): DraftSender {
  return {
    address: env.address,
    async send({ to, subject, text, threadId, inReplyTo }) {
      const token = await tokenRequest(
        { client_id: env.clientId, client_secret: env.clientSecret, refresh_token: env.refreshToken, grant_type: "refresh_token" },
        fetchFn,
      );
      const raw = Buffer.from(buildPlainMime({ from: env.address, to, subject, text, inReplyTo }), "utf8").toString("base64url");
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

// ---------- reading (the inbox watcher)

export const GMAIL_MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";

/** The headers of one email: enough to decide whether it is about an application, without reading it. */
export type MessageSummary = {
  id: string;
  threadId: string;
  from: { name: string | null; email: string };
  subject: string;
  messageIdHeader: string | null;
  receivedAt: Date;
};

export type GmailReader = {
  /** Ids of messages matching a Gmail search, newest first, at most `max`. */
  search(query: string, max: number): Promise<{ id: string; threadId: string }[]>;
  /** One message's headers. */
  summary(id: string): Promise<MessageSummary>;
  /** One message's plain text (HTML turned to text when there is no plain part). */
  text(id: string): Promise<string>;
};

const ListSchema = z.object({
  messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional(),
  nextPageToken: z.string().optional(),
});
type Part = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };
const PartSchema: z.ZodType<Part> = z.lazy(() =>
  z.looseObject({
    mimeType: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.looseObject({ data: z.string().optional() }).optional(),
    parts: z.array(PartSchema).optional(),
  }),
);
const MessageSchema = z.looseObject({
  id: z.string(),
  threadId: z.string(),
  internalDate: z.string().optional(),
  payload: PartSchema.optional(),
});

/** "Jane Doe <jane@acme.com>", '"Doe, Jane" <jane@acme.com>' or "jane@acme.com". */
export function parseAddress(value: string): { name: string | null; email: string } {
  const angle = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (angle) {
    const name = angle[1]!.replace(/^"|"$/g, "").trim();
    return { name: name || null, email: angle[2]!.trim().toLowerCase() };
  }
  return { name: null, email: value.trim().toLowerCase() };
}

const decodeData = (data: string) => Buffer.from(data, "base64url").toString("utf8");

/** Rough HTML to text: enough to classify an email, not to display it. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** The plain-text body of a Gmail message payload. */
export function messageText(payload: Part | undefined): string {
  const find = (p: Part | undefined, type: string): string | null => {
    if (!p) return null;
    if (p.mimeType === type && p.body?.data) return decodeData(p.body.data);
    for (const child of p.parts ?? []) {
      const found = find(child, type);
      if (found) return found;
    }
    return null;
  };
  const plain = find(payload, "text/plain");
  if (plain) return plain.replace(/\r\n/g, "\n");
  const html = find(payload, "text/html");
  return html ? htmlToText(html) : "";
}

export function createGmailReader(env: GmailEnv, fetchFn: FetchFn = fetch): GmailReader {
  let token: { value: string; until: number } | null = null;
  async function accessToken(): Promise<string> {
    if (token && token.until > Date.now()) return token.value;
    const t = await tokenRequest(
      { client_id: env.clientId, client_secret: env.clientSecret, refresh_token: env.refreshToken, grant_type: "refresh_token" },
      fetchFn,
    );
    token = { value: t.access_token, until: Date.now() + ((t.expires_in ?? 3600) - 60) * 1000 };
    return token.value;
  }
  async function get(url: string): Promise<unknown> {
    const res = await fetchFn(url, { headers: { authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(30_000) });
    const json: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (json as { error?: { message?: string } }).error?.message ?? "unknown error";
      const hint = res.status === 403 ? " Run `pnpm gmail:auth` again and allow reading your email." : "";
      throw new GmailError(`Gmail read failed (HTTP ${res.status}): ${msg}.${hint}`, res.status);
    }
    return json;
  }
  async function message(id: string, format: "metadata" | "full") {
    const q = format === "metadata" ? "format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID" : "format=full";
    const parsed = MessageSchema.safeParse(await get(`${GMAIL_MESSAGES_URL}/${encodeURIComponent(id)}?${q}`));
    if (!parsed.success) throw new GmailError(`Gmail message ${id} has an unexpected shape`);
    return parsed.data;
  }
  return {
    async search(query, max) {
      const out: { id: string; threadId: string }[] = [];
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({ q: query, maxResults: String(Math.min(100, max - out.length)) });
        if (pageToken) q.set("pageToken", pageToken);
        const parsed = ListSchema.safeParse(await get(`${GMAIL_MESSAGES_URL}?${q}`));
        if (!parsed.success) throw new GmailError("Gmail search response has an unexpected shape");
        out.push(...(parsed.data.messages ?? []));
        pageToken = parsed.data.nextPageToken;
      } while (pageToken && out.length < max);
      return out.slice(0, max);
    },
    async summary(id) {
      const m = await message(id, "metadata");
      const header = (name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
      return {
        id: m.id,
        threadId: m.threadId,
        from: parseAddress(header("From") ?? ""),
        subject: header("Subject") ?? "",
        messageIdHeader: header("Message-ID"),
        receivedAt: new Date(Number(m.internalDate ?? Date.now())),
      };
    },
    async text(id) {
      return messageText((await message(id, "full")).payload);
    },
  };
}
