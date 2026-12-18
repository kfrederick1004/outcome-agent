import { expect, test } from "@playwright/test";

/**
 * README screenshots of the demo (fictional data only). Skipped unless SCREENSHOTS=1:
 *   SCREENSHOTS=1 BASE_URL=https://outcomeagent.app pnpm e2e screenshots --project desktop
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to refresh docs/screenshots");
test.use({ viewport: { width: 1280, height: 860 }, colorScheme: "light" });

const shot = (name: string) => `docs/screenshots/${name}.png`;

test("capture the demo flow", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
  await page.screenshot({ path: shot("1-landing") });

  await page.addStyleTag({ content: "header.site { position: static }" });
  await page.goto("/demo");
  await page.addStyleTag({ content: "header.site { position: static }" });
  await page.screenshot({ path: shot("2-pick-profile") });
  await page.getByTestId("profile-fullstack-engineer").click();
  await page.getByTestId("find-matches").click();
  const top = page.getByTestId("match-card").first();
  await top.getByTestId("details").click();
  await top.getByTestId("draft").click();
  await expect(top.getByTestId("draft-body")).toBeVisible();
  await top.getByTestId("approve").click();
  await page.getByTestId("match-card").nth(1).getByTestId("approve").click();
  await top.scrollIntoViewIfNeeded();
  await page.getByTestId("results").screenshot({ path: shot("3-matches") });
  await top.screenshot({ path: shot("4-reasons-and-draft") });

  await page.goto("/demo/tracker");
  await page.getByTestId("preview-digest").click();
  await expect(page.getByTestId("digest-preview")).toBeVisible();
  await page.screenshot({ path: shot("5-tracker-and-digest"), fullPage: true });
});
