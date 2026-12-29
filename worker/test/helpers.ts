import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Embedder } from "../src/ranking/embedder";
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

/**
 * A deterministic stand-in for the local embedding model: hashes words into a vector,
 * so texts sharing words are similar. No model download, so tests stay offline.
 */
export function fakeEmbedder(dims = 256): Embedder & { calls: number } {
  const state = { calls: 0 };
  const embedder: Embedder = {
    model: "fake-hash-embedder",
    async embed(texts) {
      state.calls++;
      return texts.map((text) => {
        const v = new Float32Array(dims);
        for (const word of text.toLowerCase().match(/[a-z0-9+#]+/g) ?? []) {
          let h = 2166136261;
          for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
          v[(h >>> 0) % dims]! += 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      });
    },
  };
  return Object.defineProperty(embedder, "calls", { get: () => state.calls }) as Embedder & { calls: number };
}
