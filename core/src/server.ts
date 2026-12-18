// Server-only helpers (Node APIs). Import from "@outcome/core/server", never from client code.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { JobInputError } from "./jobs/pasted";
import type { FetchFn } from "./jobs/types";

/** True for loopback, private, link-local and other addresses a public fetch must never reach. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    return mapped ? isPrivateAddress(mapped[1]!) : false;
  }
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function assertPublic(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new JobInputError("Only http and https links are supported.");
  if (url.port && !["80", "443"].includes(url.port)) throw new JobInputError("That link uses an unusual port; paste the posting text instead.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new JobInputError("That link isn't a public web page.");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new JobInputError("Couldn't find that website. Check the link, or paste the posting text.");
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new JobInputError("That link isn't a public web page.");
}

/**
 * fetch for links visitors paste: refuses private and loopback addresses (SSRF), and follows at
 * most three redirects itself so each hop is checked too.
 */
export function guardedFetch(base: FetchFn = fetch): FetchFn {
  return async (input, init) => {
    let url = new URL(input);
    for (let hop = 0; hop <= 3; hop++) {
      await assertPublic(url);
      const res = await base(url.toString(), { ...init, redirect: "manual" });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) return res;
      url = new URL(location, url);
    }
    throw new JobInputError("That link redirects too many times. Paste the posting text instead.");
  };
}
