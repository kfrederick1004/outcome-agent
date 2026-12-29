import "server-only";
import { createDb, type Db } from "@outcome/db";

// One pool per server process; survives dev hot reloads.
const globalForDb = globalThis as unknown as { outcomeDb?: Db };

export function getDb(): Db {
  globalForDb.outcomeDb ??= createDb().db;
  return globalForDb.outcomeDb;
}
