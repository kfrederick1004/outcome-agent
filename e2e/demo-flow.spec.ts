import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
});

test("landing page explains the tool and leads into the demo", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("finds the jobs that fit you");
  await page.getByTestId("try-demo").click();
  await expect(page).toHaveURL(/\/demo$/);
  await expect(page.getByRole("heading", { name: "Try Outcome Agent" })).toBeVisible();
});

test("full flow: sample profile → matches with reasons → draft → approve → tracker → morning email", async ({ page }) => {
  await page.goto("/demo");
  await page.getByTestId("profile-fullstack-engineer").click();
  await expect(page.getByTestId("profile-summary")).toContainText("Maya Chen");

  await page.getByTestId("find-matches").click();
  const results = page.getByTestId("results");
  await expect(results).toBeVisible();
  const cards = results.getByTestId("match-card");
  await expect(cards.first()).toHaveAttribute("data-verdict", "strong");
  await expect(results.getByRole("heading", { level: 2 })).toContainText("4 of 15 fit");

  // Reasons: which experience meets which requirement, and what's missing.
  const top = cards.first();
  await expect(top).toContainText("Senior Full-Stack Engineer");
  await top.getByTestId("details").click();
  await expect(top.getByTestId("met")).toContainText("Senior Software Engineer at Ledgerline");

  // Draft: the email to the named contact and tailored bullets.
  await top.getByTestId("draft").click();
  const draft = top.getByTestId("draft-body");
  await expect(draft).toContainText("Hi Dana,");
  await expect(draft).toContainText("Not sent");
  await expect(top.getByTestId("bullets").locator("li")).not.toHaveCount(0);

  // Approve two, reject one.
  await top.getByTestId("approve").click();
  await expect(top.getByTestId("decision")).toHaveText("Approved");
  await cards.nth(1).getByTestId("approve").click();
  await cards.nth(2).getByTestId("reject").click();
  await expect(cards.nth(2).getByTestId("decision")).toHaveText("Rejected");

  // The rest are one click away, with their reasons.
  await page.getByTestId("show-all").click();
  await expect(cards).toHaveCount(15);

  await page.getByTestId("go-tracker").click();
  await expect(page).toHaveURL(/\/demo\/tracker$/);
  await expect(page.getByTestId("tracker-row")).toHaveCount(2);

  await page.getByTestId("preview-digest").click();
  await expect(page.getByTestId("digest-subject")).toHaveText(/Outcome Agent: 2 new matches · top 96: Senior Full-Stack Engineer at Harborview Software/);
  const frame = page.frameLocator("iframe.digest-frame");
  await expect(frame.getByText("Nothing has been sent or applied for.", { exact: false })).toBeVisible();
});

test("tracker survives a reload, and an empty tracker points back to the demo", async ({ page }) => {
  await page.goto("/demo/tracker");
  await expect(page.getByTestId("tracker-empty")).toBeVisible();
  await page.goto("/demo");
  await page.getByTestId("profile-product-designer").click();
  await page.getByTestId("find-matches").click();
  await page.getByTestId("match-card").first().getByTestId("approve").click();
  await page.goto("/demo/tracker");
  await page.reload();
  await expect(page.getByTestId("tracker-row")).toHaveCount(1);
  await expect(page.getByTestId("tracker-row")).toContainText("UX Designer, Mobile");
});

test("pasted resume becomes a profile, and a pasted job is matched against it", async ({ page }) => {
  await page.goto("/demo");
  await page.getByTestId("profile-paste").click();
  await page.getByLabel("Your resume (plain text)").fill(
    [
      "Riley Park",
      "riley@example.com",
      "",
      "Senior Frontend Engineer at Brightwave, Mar 2021 – Present",
      "- Built a React and TypeScript design system used by 6 product teams",
      "- Led accessibility work to meet WCAG AA across the web app",
      "",
      "Frontend Engineer, Clearpath, Jun 2018 – Feb 2021",
      "- Shipped Next.js marketing and checkout pages",
      "- Wrote component tests with Storybook and Playwright",
    ].join("\n"),
  );
  await page.getByTestId("build-profile").click();
  await expect(page.getByTestId("profile-summary")).toContainText("Riley Park");

  await page.getByTestId("jobs-pasted").click();
  await page.getByLabel(/Or paste the posting text/).fill(
    [
      "Senior Frontend Engineer at Lattice Labs",
      "Location: Remote",
      "",
      "Requirements",
      "- 4+ years building React and TypeScript apps",
      "- Experience with design systems and Storybook",
      "- Accessibility (WCAG AA)",
      "",
      "Compensation",
      "$150,000 - $175,000 base salary",
    ].join("\n"),
  );
  await page.getByTestId("find-matches").click();
  const card = page.getByTestId("match-card");
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute("data-verdict", "strong");
  await expect(card).toContainText("Lattice Labs");
});

test("LinkedIn links are refused with a way forward, not scraped", async ({ page }) => {
  await page.goto("/demo");
  await page.getByTestId("profile-freelance-contractor").click();
  await page.getByTestId("jobs-pasted").click();
  await page.getByLabel(/Job link/).fill("https://www.linkedin.com/jobs/view/123456");
  await page.getByTestId("find-matches").click();
  await expect(page.getByTestId("error")).toContainText("LinkedIn links aren't read automatically");
});
