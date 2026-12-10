import { defineConfig } from "vitest/config";

export default defineConfig({
  // Each test starts an in-memory Postgres (PGlite) and runs every migration; under a parallel run
  // that can pass 10 s on a busy machine, so allow 30.
  test: { name: "worker", include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
