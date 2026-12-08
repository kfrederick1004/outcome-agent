import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FetchFn } from "../src/sources/types";

export const fixturePath = (name: string) => fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url));
export const readFixture = <T = unknown>(name: string): T => JSON.parse(readFileSync(fixturePath(name), "utf8")) as T;

export type GreenhouseFixture = { jobs: Record<string, unknown>[]; meta: { total: number } };
export const greenhouseFixture = () => readFixture<GreenhouseFixture>("greenhouse/anthropic-jobs.json");

/** A fetch that serves `body` as JSON and records the URLs it was called with. */
export function fakeFetch(body: unknown, status = 200): FetchFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return Object.assign(fn, { calls });
}
