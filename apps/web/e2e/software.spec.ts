import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, uid } from "./helpers";

// Fake data only: a fake software company and three fake subscribing businesses, from the Stripe stand-in in start-api.mjs.

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fitsNarrow(page: Page) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(before);
}

test("software company: connect Stripe, then the numbers, customer accounts, sales by state and the books", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Robin Founder");
  await page.getByLabel("Email").fill(`e2e${uid()}@example.com`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Acme Apps");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Software company/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();

  // The tool is on the dashboard, and in More.
  await page.getByRole("link", { name: "Open Software" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Software subscriptions" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Stripe" })).toBeDisabled();
  await expectAccessible(page, "software subscriptions, not connected");

  await page.getByLabel("Publishable key").fill("pk_test_e2e");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByText("Read from Stripe: 3 customers, 3 subscriptions, 4 invoices.")).toBeVisible();
  await expect(page.getByText(/Connected in test mode/)).toBeVisible();

  // Your numbers: Riverside 49 a month + Lone Star 588 a year (49 a month); Bay Pilates is on a trial.
  const now = page.getByRole("list", { name: "Now" });
  await expect(now).toContainText("$98.00");
  await expect(now).toContainText("Paying subscribers");
  await expect(now).toContainText("Card failed");
  await expect(page.getByRole("table", { name: /By month/ })).toBeVisible();

  // Customer accounts, with a search.
  const list = page.getByRole("list", { name: "Customers" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("listitem").first()).toContainText("Lone Star Fitness");
  await expect(list.getByRole("listitem").first()).toContainText("1 failed payment");
  await page.getByLabel("Find a customer").fill("bay");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText(/Free trial until/);
  await page.getByLabel("Find a customer").fill("");

  // Sales by state.
  const states = page.getByRole("table", { name: /Sales by state/ });
  await expect(states.getByRole("row", { name: /Texas/ })).toContainText("$500,000");
  await expect(states.getByRole("row", { name: /Kansas/ })).toContainText("$98.00");
  await expect(page.getByText("Set your business's state")).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download spreadsheet of customer accounts" }).click();
  expect((await download).suggestedFilename()).toMatch(/^customers-\d{4}-\d{2}-\d{2}\.csv$/);

  await expectAccessible(page, "software subscriptions");
  await fitsNarrow(page);

  // The books: subscription income and Stripe's fees are in Profit and loss.
  await page.goto("/more");
  await expect(page.getByRole("link", { name: /Software subscriptions/ })).toBeVisible();
  await page.goto("/accounting");
  await page.getByRole("link", { name: /Profit and loss/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Profit and loss" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Software subscriptions", exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Bank and card fees/ })).toBeVisible();

  // Money in and out, and the Sales tax report with a table by state.
  await page.goto("/accounting/reports/money-in-out");
  await expect(page.getByRole("rowheader", { name: "Software subscriptions (Stripe)" })).toBeVisible();
  await page.goto("/accounting/reports/sales-tax");
  await expect(page.getByRole("table", { name: /Software subscriptions by state/ })).toBeVisible();
  await expectAccessible(page, "sales tax with software by state");
  await fitsNarrow(page);
});
