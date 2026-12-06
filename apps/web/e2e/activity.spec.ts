import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("activity log: the log check says when it was last checked, and Check now checks it", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Activity log/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Activity log" })).toBeVisible();

  const card = page.getByRole("region", { name: "Log check" });
  // The daily check may or may not have run since this practice was made.
  await expect(card).toContainText(/Not checked yet\. The app checks every entry once a day\.|Every entry checks out\./);
  await card.getByRole("button", { name: "Check now" }).click();
  await expect(card.getByRole("status").filter({ hasText: "Checked just now: every entry checks out." })).toBeVisible();
  await expect(card).toContainText("Every entry checks out. Last checked");
  // The check itself is in the log.
  await page.reload();
  await expect(page.getByRole("region", { name: "Activity log entries" })).toContainText("Activity log checked");
  await expect(page.getByRole("region", { name: "Log check" })).toContainText("Every entry checks out. Last checked");
  await expectAccessible(page, "activity log");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
});
