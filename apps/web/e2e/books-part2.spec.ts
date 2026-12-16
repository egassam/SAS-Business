import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** At 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

// Fake data only.
test("books part 2: owner money, balance sheet, tax lines, and partners with shares", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // Owner money: $3,000 put in, $500 taken out.
  await page.goto("/accounting/books");
  await page.getByRole("link", { name: /Owner money/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Owner money" })).toBeVisible();
  await page.getByLabel("Amount in dollars").fill("3000");
  await page.getByLabel("Note (optional)").fill("Fake start-up money");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $3,000.00 put in" })).toBeVisible();
  await page.getByRole("radio", { name: /Money taken out/ }).check();
  await expect(page.getByLabel("Came out of")).toBeVisible();
  await page.getByLabel("Amount in dollars").fill("500");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $500.00 taken out (draw)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /\$3,000\.00 put in, \$500\.00 taken out/ })).toBeVisible();
  await expectAccessible(page, "owner money");
  await narrowAndZoomed(page);

  // Balance sheet: checking $2,500 = owner's investment $3,000 less draws $500; compare with last year end.
  await page.goto("/accounting/books/balance-sheet");
  await expect(page.getByRole("heading", { level: 1, name: "Balance sheet" })).toBeVisible();
  await expect(page.getByRole("row", { name: /1000 Checking/ })).toContainText("$2,500.00");
  await expect(page.getByRole("row", { name: /3000 Owner's investment/ })).toContainText("$3,000.00");
  await expect(page.getByRole("row", { name: /3100 Owner's draws/ })).toContainText("-$500.00");
  await expect(page.getByRole("row", { name: "Total liabilities and equity" })).toContainText("$2,500.00");
  await page.getByRole("button", { name: "Last year end" }).click();
  await expect(page.getByRole("columnheader", { name: /-12-31$/ })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download for Excel (CSV)" }).click();
  expect((await download).suggestedFilename()).toMatch(/^balance-sheet-/);
  await expectAccessible(page, "balance sheet with comparison");
  await narrowAndZoomed(page);

  // An expense, then profit and loss by Schedule C line; rent moved to another line on the chart of accounts.
  await page.goto("/accounting/expenses");
  await page.getByLabel("Amount in dollars").fill("800");
  await page.getByLabel("Category").selectOption({ label: "Rent or space" });
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added: $800.00" })).toBeVisible();
  await page.goto("/accounting/books/tax-lines");
  await expect(page.getByRole("heading", { level: 1, name: "Profit and loss by tax line" })).toBeVisible();
  await expect(page.getByText("Schedule C (Form 1040)")).toBeVisible();
  await expect(page.getByRole("row", { name: /Line 20b: Rent: other business property/ })).toContainText("$800.00");
  await expectAccessible(page, "tax lines");
  await narrowAndZoomed(page);
  await page.goto("/accounting/books/accounts");
  await page.getByRole("button", { name: /Change 6000 Rent or space/ }).click();
  await page.getByLabel("Line on Schedule C (Form 1040)").selectOption({ label: "Line 27a: Other expenses" });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Line 27a: Other expenses (chosen)")).toBeVisible();
  await page.goto("/accounting/books/tax-lines");
  await expect(page.getByRole("row", { name: /Line 27a: Other expenses/ })).toContainText("$800.00");

  // A sole owner has no partners list.
  await page.goto("/accounting/books/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Books settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Partners and shares/ })).toHaveCount(0);
});

test("books part 2: a partnership sets its partners and shares", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.goto("/accounting/books/settings");
  await page.getByLabel("Business type").selectOption({ label: "Partnership or multi-member LLC" });
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const partners = page.getByRole("form", { name: "Partners and shares" });
  await expect(partners).toBeVisible();
  await partners.getByRole("group", { name: "Partner 1" }).getByLabel("Name").fill("Fake Ana");
  await partners.getByRole("group", { name: "Partner 2" }).getByLabel("Name").fill("Fake Ben");
  await partners.getByRole("group", { name: "Partner 1" }).getByLabel("Share (%)").fill("70");
  await expect(partners.getByText("must be 100%")).toBeVisible();
  await partners.getByRole("button", { name: "Save partners" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The shares add up to 120%" })).toBeVisible();
  await partners.getByRole("group", { name: "Partner 2" }).getByLabel("Share (%)").fill("30");
  await partners.getByRole("button", { name: "Save partners" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved 2 partners." })).toBeVisible();
  await expectAccessible(page, "books settings with partners");
  await narrowAndZoomed(page);

  // Owner money for a partner, then the chart shows each partner's accounts.
  await page.goto("/accounting/books/owner-money");
  await page.getByLabel("Partner").selectOption({ label: "Fake Ben" });
  await page.getByLabel("Amount in dollars").fill("1000");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $1,000.00 put in" })).toBeVisible();
  await expect(page.getByRole("region", { name: /put in/ }).getByText(/Fake Ben/)).toBeVisible();
  await page.goto("/accounting/books/balance-sheet");
  await expect(page.getByRole("row", { name: /Capital: Fake Ben/ })).toContainText("$1,000.00");
  await expectAccessible(page, "partnership balance sheet");
});
