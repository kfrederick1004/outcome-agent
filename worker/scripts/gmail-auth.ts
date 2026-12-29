/**
 * One-time Gmail sign-in for the digest, the Outbox and the inbox watcher: `pnpm gmail:auth`.
 *
 * Needs GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env (see docs/gmail-setup.md). Opens
 * Google's sign-in in your browser, catches the answer on a local port, and writes
 * GMAIL_REFRESH_TOKEN and GMAIL_ADDRESS to .env. Nothing is sent anywhere but Google.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { loadRootEnv, repoRoot } from "@outcome/db";
import { authUrl, exchangeCode, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE } from "@outcome/db";

loadRootEnv();
const clientId = process.env.GMAIL_CLIENT_ID?.trim();
const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error("GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set in .env first.");
  console.error("Follow docs/gmail-setup.md to create them (about 10 minutes, once).");
  process.exit(1);
}

const codeVerifier = randomBytes(32).toString("base64url");
const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
const state = randomBytes(16).toString("hex");

/** Sets KEY=value lines in .env, replacing existing ones and keeping everything else. */
function writeEnv(values: Record<string, string>): void {
  const file = path.join(repoRoot(), ".env");
  let lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const at = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (at >= 0) lines[at] = line;
    else lines = [...lines.filter((l, i) => !(i === lines.length - 1 && l === "")), line, ""];
  }
  writeFileSync(file, lines.join("\n"), { mode: 0o600 });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  const page = (msg: string) =>
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<p style="font:16px system-ui">${msg}</p>`);
  const error = url.searchParams.get("error");
  if (error || url.searchParams.get("state") !== state) {
    page(error ? `Sign-in was cancelled (${error}). You can close this tab.` : "That sign-in link didn't match. Run pnpm gmail:auth again.");
    console.error(error ? `Sign-in cancelled: ${error}` : "State mismatch: ignoring that callback.");
    finish(1);
    return;
  }
  try {
    const { refreshToken, address, scopes } = await exchangeCode({
      clientId,
      clientSecret,
      code: url.searchParams.get("code") ?? "",
      redirectUri,
      codeVerifier,
    });
    writeEnv({ GMAIL_REFRESH_TOKEN: refreshToken, GMAIL_ADDRESS: address });
    page(`Signed in as ${address}. You can close this tab.`);
    console.log(`Signed in as ${address}. Saved GMAIL_REFRESH_TOKEN and GMAIL_ADDRESS to .env.`);
    console.log("The digest will only ever be sent to that address.");
    // Google lets you untick permissions on the consent screen.
    if (scopes.length && !scopes.includes(GMAIL_SEND_SCOPE)) {
      console.warn("You didn't allow sending: the digest and the Outbox's Send button won't work. Run pnpm gmail:auth again and tick it.");
    }
    if (scopes.length && !scopes.includes(GMAIL_READ_SCOPE)) {
      console.warn("You didn't allow reading: the inbox watcher won't see replies. Run pnpm gmail:auth again and tick it.");
    }
    finish(0);
  } catch (err) {
    page("Sign-in failed. See the terminal for details.");
    console.error((err as Error).message);
    finish(1);
  }
});

let redirectUri = "";
function finish(code: number): void {
  clearTimeout(timer);
  server.close(() => process.exit(code));
}
const timer = setTimeout(() => {
  console.error("Timed out after 5 minutes without a sign-in. Run pnpm gmail:auth again.");
  finish(1);
}, 5 * 60_000);

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address() as { port: number };
  redirectUri = `http://127.0.0.1:${port}/callback`;
  const link = authUrl({ clientId, redirectUri, state, codeChallenge });
  console.log("Opening Google sign-in in your browser. If it doesn't open, visit:\n");
  console.log(`  ${link}\n`);
  if (process.platform === "darwin") execFile("open", [link]);
});
