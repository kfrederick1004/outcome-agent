import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests of the public demo. By default they build nothing: they start the already
 * built web app in demo mode on port 3100. Point them at a deployment with BASE_URL:
 *   BASE_URL=https://outcomeagent.app pnpm e2e
 */
const external = process.env.BASE_URL;
const port = 3100;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: external ?? `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /smoke/ },
  ],
  webServer: external
    ? undefined
    : {
        command: `pnpm --filter @outcome/web exec next start -H 127.0.0.1 -p ${port}`,
        url: `http://127.0.0.1:${port}/welcome`,
        reuseExistingServer: !process.env.CI,
        env: { OUTCOME_MODE: "demo", ANTHROPIC_API_KEY: "" },
        timeout: 60_000,
      },
});
