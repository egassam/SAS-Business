import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Each Books screen at 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const yearStart = `${today.slice(0, 4)}-01-01`;

// Fake data only.
test("books: chart of accounts, opening balances, a journal entry and undo, trial balance, general ledger, settings", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await page.goto("/accounting");
  await page.getByRole("link", { name: "Books", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Books" })).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The books match your reports." })).toBeVisible();
  await expectAccessible(page, "books home");
  await narrowAndZoomed(page);

  // Chart of accounts: add a savings account for an equipment loan, rename it; the app's own accounts keep their number.
  await page.getByRole("link", { name: /Chart of accounts/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chart of accounts" })).toBeVisible();
  await page.getByLabel("Number").fill("2710");
  await page.getByLabel("Name").fill("Table loan");
  await page.getByLabel("Kind of account").selectOption("liability");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added 2710 Table loan." })).toBeVisible();
  await page.getByRole("button", { name: "Change 2710 Table loan" }).click();
  await page.getByRole("form", { name: "Change 2710 Table loan" }).getByLabel("Name").fill("Massage table loan");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved 2710 Massage table loan." })).toBeVisible();
  await page.getByRole("button", { name: "Change 1050 Cash drawer" }).click();
  await expect(page.getByText("its number stays 1050")).toBeVisible();
  await expectAccessible(page, "chart of accounts, changing an app account");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await narrowAndZoomed(page);

  // Opening balances: $2,500 in checking and $800 owed on the table loan.
  await page.goto("/accounting/books/opening");
  await expect(page.getByRole("heading", { level: 1, name: "Opening balances" })).toBeVisible();
  await page.getByLabel("Books start on").fill(yearStart);
  await page.getByLabel("Account").selectOption({ label: "1000 Checking" });
  await page.getByLabel("Amount in dollars").fill("2500");
  await page.getByRole("button", { name: "Add another balance" }).click();
  const second = page.getByRole("group", { name: "Balance 2" });
  await second.getByLabel("Account").selectOption({ label: "2710 Massage table loan" });
  await second.getByLabel("Amount in dollars").fill("800");
  await expectAccessible(page, "opening balances");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Save opening balances" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Opening balances saved" })).toBeVisible();

  // A journal entry: $100 from checking into the cash drawer. Unbalanced first, then right.
  await page.goto("/accounting/books/new-entry");
  await expect(page.getByRole("heading", { level: 1, name: "New journal entry" })).toBeVisible();
  await page.getByLabel("Memo (optional)").fill("Float for the drawer");
  const l1 = page.getByRole("group", { name: "Line 1" });
  const l2 = page.getByRole("group", { name: "Line 2" });
  await l1.getByLabel("Account").selectOption({ label: "1050 Cash drawer" });
  await l1.getByLabel("Debit").fill("100");
  await l2.getByLabel("Account").selectOption({ label: "1000 Checking" });
  await l2.getByLabel("Credit").fill("90");
  await expect(page.getByText("Off by $10.00")).toBeVisible();
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Debits ($100.00) must equal credits ($90.00)." })).toBeVisible();
  await expectAccessible(page, "new journal entry with an error");
  await narrowAndZoomed(page);
  await l2.getByLabel("Credit").fill("100");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $100.00" })).toBeVisible();

  // Trial balance: checking $2,400, drawer $100, loan $800, opening balance equity $1,700.
  await page.goto("/accounting/books/trial-balance");
  await expect(page.getByRole("heading", { level: 1, name: "Trial balance" })).toBeVisible();
  await expect(page.getByRole("row", { name: /1000 Checking/ })).toContainText("$2,400.00");
  await expect(page.getByRole("row", { name: /3950 Opening balance equity/ })).toContainText("$1,700.00");
  await expect(page.getByRole("row", { name: /Total/ })).toContainText("$2,500.00");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download for Excel (CSV)" }).click();
  expect((await download).suggestedFilename()).toMatch(/^trial-balance-/);
  await expectAccessible(page, "trial balance");
  await narrowAndZoomed(page);

  // General ledger for checking: running balance.
  await page.goto("/accounting/books/ledger");
  await expect(page.getByRole("heading", { level: 1, name: "General ledger" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Opening balances/ })).toContainText("$2,500.00");
  await expect(page.getByRole("row", { name: /Float for the drawer/ })).toContainText("$2,400.00");
  await expectAccessible(page, "general ledger");
  await narrowAndZoomed(page);

  // Journal: the typed entry is marked and can be undone.
  await page.goto("/accounting/books/journal");
  await expect(page.getByRole("heading", { level: 1, name: "Journal" })).toBeVisible();
  await expect(page.getByText("Float for the drawer")).toBeVisible();
  await page.getByRole("button", { name: /Undo Typed entry on .*\$100\.00/ }).click();
  await expectAccessible(page, "journal, confirming an undo");
  await page.getByRole("button", { name: "Yes, undo it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Undone: the entry on" })).toBeVisible();
  await expect(page.getByText("Undo of an entry").first()).toBeVisible();
  await narrowAndZoomed(page);

  // Settings (owner): close the books through yesterday... or the start of the year.
  await page.goto("/accounting/books/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Books settings" })).toBeVisible();
  await page.getByLabel("Business type").selectOption({ label: "Single-member LLC" });
  await expect(page.getByLabel("Business type")).toHaveValue("single_llc");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "can't change once the books have entries" })).toBeVisible();
  await page.getByLabel("Business type").selectOption({ label: "Sole owner" });
  await page.getByLabel("Close the books through (optional)").fill(yearStart);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Nothing dated on or before" })).toBeVisible();
  await expectAccessible(page, "books settings");
  await narrowAndZoomed(page);
});
