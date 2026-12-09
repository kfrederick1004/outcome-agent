import { fileURLToPath } from "node:url";

/** Kept out of client.ts: bundlers (Next.js) try to resolve this URL as an asset. */
export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
