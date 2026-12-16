import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

// Bringing a business over from QuickBooks Online (Replace QuickBooks part 6). Fake data only.

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

const csv = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });
const us = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;

test("QuickBooks books: trial balance with accounts matched, vendors, unpaid invoices and bills, then undo", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const start = `${today.slice(0, 8)}01`;
  const asOf = plusDays(start, -1);
  const earlier = plusDays(start, -20);

  await page.goto("/import");
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await page.getByLabel("Files to import").setInputFiles([
    csv("customers.csv", ["Customer,Phone Numbers,Email", "Jamie Fakename,555-0102,jamie@example.com", "Pat Testperson,555-0103,"]),
    csv("Trial Balance.csv", [
      "Trial Balance",
      "Healing Hands Massage",
      `"As of ${new Date(`${asOf}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}"`,
      "",
      ",Debit,Credit",
      'Checking,"5,200.00",',
      "Accounts Receivable (A/R),650.00,",
      'Massage Tables,"2,400.00",',
      "Accounts Payable (A/P),,300.00",
      "Chase Ink Card,,450.00",
      'Owner\'s Investment,,"5,000.00"',
      'Services,,"9,000.00"',
      'Rent or Lease,"6,000.00",',
      "Bank Fees,500.00,",
      'TOTAL,"$14,750.00","$14,750.00"',
    ]),
    csv("Account List.csv", ["Account List", "", "Account,Type,Detail type,Description,Balance", "Massage Tables,Fixed Assets,Machinery & Equipment,,2400.00", "Chase Ink Card,Credit Card,Credit Card,,450.00"]),
    csv("Vendor Contact List.csv", ["Vendor,Email,Phone Numbers,Track 1099,Tax ID", "Linen Supply Co,orders@linen.example,555-0100,No,", "Pat Helper,pat@helper.example,555-0101,Yes,123-45-6789"]),
    csv("Open Invoices.csv", [
      "Open Invoices",
      "",
      "Date,Transaction type,Num,Due date,Amount,Open balance",
      "Jamie Fakename",
      `${us(earlier)},Invoice,1045,${us(asOf)},600.00,600.00`,
      "Total for Jamie Fakename,,,,600.00,600.00",
      "Pat Testperson",
      `${us(earlier)},Invoice,1040,${us(start)},50.00,50.00`,
      "Total for Pat Testperson,,,,50.00,50.00",
    ]),
    csv("Unpaid Bills.csv", ["Unpaid Bills", "", "Date,Transaction type,Num,Due date,Amount,Open balance", "Linen Supply Co", `${us(earlier)},Bill,INV-88,${us(start)},300.00,300.00`, "Total for Linen Supply Co,,,,300.00,300.00"]),
  ]);
  await expect(page.getByRole("heading", { name: "What we found" })).toBeVisible();

  const trial = page.getByRole("region", { name: "Account balances (QuickBooks Trial Balance)" });
  await expect(trial).toContainText("9 accounts");
  await expect(trial).toContainText("debits $14,750.00, credits $14,750.00.");
  await expect(trial.getByLabel("Books start on")).toHaveValue(start);
  await expect(trial).toContainText("Income and expenses before the start date ($2,500.00 profit) go into Retained earnings");
  await expect(trial).toContainText("Money clients owe ($650.00) comes from the Open Invoices report");
  // Matched by type and name; the account list says Massage Tables is a fixed asset, so it's a new asset account.
  await expect(trial.getByLabel("Where “Checking” goes")).toHaveValue(/.+/);
  await expect(trial.getByLabel("Where “Checking” goes").locator("option:checked")).toHaveText("1000 Checking");
  await expect(trial.getByLabel("Where “Chase Ink Card” goes").locator("option:checked")).toHaveText("2100 Business credit card");
  await expect(trial.getByLabel("Where “Rent or Lease” goes").locator("option:checked")).toHaveText("6000 Rent or space");
  await expect(trial.getByLabel("Where “Massage Tables” goes")).toHaveValue("new:asset");
  // The person can change a match: Bank Fees to card and payment fees.
  await trial.getByLabel("Where “Bank Fees” goes").selectOption({ label: "6900 Card and payment fees" });
  await expect(page.getByRole("region", { name: "Chart of accounts (QuickBooks Account List)" })).toContainText("used to match the trial balance");
  await expect(page.getByRole("region", { name: "Vendors" })).toContainText("2 vendors, 1 marked for 1099.");
  await expect(page.getByRole("region", { name: "Unpaid invoices (QuickBooks Open Invoices)" })).toContainText("2 unpaid invoices, $650.00 still owed.");
  await expect(page.getByRole("region", { name: "Unpaid bills (QuickBooks Unpaid Bills)" })).toContainText("1 unpaid bill, $300.00 still owed.");
  await expectAccessible(page, "QuickBooks import, checking the accounts");
  await narrowAndZoomed(page);

  await page.getByRole("button", { name: "Import all 6 files" }).click();
  await expect(page.getByRole("heading", { name: "What was imported" })).toBeFocused();
  await expect(page.getByRole("status").or(page.getByRole("alert")).filter({ hasText: "All done: 6 files imported." })).toBeVisible();
  await expect(trial).toContainText("8 accounts matched, 1 new account added; opening balances on");
  await expect(trial).toContainText("$2,500.00 profit before then went into Retained earnings");
  await expect(page.getByRole("region", { name: "Vendors" })).toContainText("2 vendors added.");
  await expect(page.getByRole("region", { name: "Unpaid invoices (QuickBooks Open Invoices)" })).toContainText("2 unpaid invoices ($650.00) added.");
  await expect(page.getByRole("region", { name: "Unpaid bills (QuickBooks Unpaid Bills)" })).toContainText("1 unpaid bill ($300.00) added.");
  const history = page.getByRole("region", { name: "Brought in from QuickBooks" });
  await expect(history).toContainText("opening balances, 1 new account, 2 vendors, 1 unpaid bill, 2 unpaid invoices");
  await expectAccessible(page, "QuickBooks import, results");

  // The books have the opening balances and match the reports.
  await page.goto("/accounting/books");
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The books match your reports." })).toBeVisible();
  await page.goto("/accounting/books/bills");
  await expect(page.getByRole("listitem").filter({ hasText: "Linen Supply Co" }).first()).toBeVisible();

  // Undo, in one step, after saying yes.
  await page.goto("/import");
  await history.getByRole("button", { name: /^Undo this import/ }).click();
  await expect(history.getByText("Undo everything from this import?")).toBeVisible();
  await expectAccessible(page, "QuickBooks import, undo question");
  await history.getByRole("button", { name: "Yes, undo it" }).click();
  await expect(history.getByRole("status").or(history.getByRole("alert")).filter({ hasText: "Undone: the opening balances, 2 invoices voided, 1 bill removed" })).toBeVisible();
  await expect(history.getByText("Undone", { exact: true })).toBeVisible();
  await narrowAndZoomed(page);
});
