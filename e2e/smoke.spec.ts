import { expect, test } from "@playwright/test";

test("landing and demo load without console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByTestId("try-demo")).toBeVisible();
  await page.goto("/demo");
  await expect(page.getByTestId("profile-fullstack-engineer")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the private review app is not reachable on the demo", async ({ request }) => {
  for (const path of ["/pipeline", "/outbox", "/match/1", "/resume/1"]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  expect((await request.post("/", { headers: { "next-action": "x" } })).status()).toBe(404);
});
