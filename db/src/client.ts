import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

/** Any Drizzle Postgres database over our schema: node-postgres in the app, PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Directory holding pnpm-workspace.yaml, found by walking up from `from`. */
export function repoRoot(from = process.cwd()): string {
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(from);
    dir = parent;
  }
}

let envLoaded = false;
/** Loads the repo-root .env once, without overriding variables already set. */
export function loadRootEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(repoRoot(), ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(name: string): string {
  loadRootEnv();
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

export function createDb(url = requireEnv("DATABASE_URL")): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const db = drizzle(pool, { schema });
  return { db, close: () => pool.end() };
}

export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
