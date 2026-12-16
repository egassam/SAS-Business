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

// Fake data only: a made-up checking statement from yesterday.
test("bank and cards: bring in a statement, sort lines with a rule, reconcile, and the report", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const y = new Date(Date.now() - 86400000);
  const d = `${String(y.getMonth() + 1).padStart(2, "0")}/${String(y.getDate()).padStart(2, "0")}/${y.getFullYear()}`;
  const csv = ["Date,Description,Amount", `${d},FAKE OFFICE STORE #12,-25.99`, `${d},FAKE OFFICE STORE #12,-25.99`, `${d},INTEREST PAID,15.00`, `${d},ZELLE TO FAKE OWNER,-300.00`].join("\n");

  await page.goto("/accounting/books");
  await page.getByRole("link", { name: /Bank and cards/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bank and cards" })).toBeVisible();
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue(/.+/);
  await page.getByLabel("Statement file").setInputFiles({ name: "fake-checking.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText(/fake-checking\.csv: 4 lines/)).toBeVisible();
  await expectAccessible(page, "bank statement preview");
  await page.getByRole("button", { name: "Bring in 4 lines to Checking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Brought in 4 lines" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lines to sort (4)" })).toBeVisible();
  await expectAccessible(page, "bank lines to sort");
  await narrowAndZoomed(page);

  // Supplies, with a rule for the store: the second purchase is sorted by it.
  await page.getByRole("button", { name: "Sort FAKE OFFICE STORE #12, Money out $25.99" }).first().click();
  const form = page.getByRole("form", { name: "Sort FAKE OFFICE STORE #12" });
  await form.getByRole("radio", { name: /^Expense/ }).check();
  await form.getByLabel("Category").selectOption({ label: "Supplies (oils, lotions, linens)" });
  await form.getByRole("checkbox", { name: "Always do this for lines like this" }).check();
  await expect(form.getByLabel("Lines whose description has these words")).toHaveValue("fake office store");
  await expectAccessible(page, "sorting a bank line");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rule saved; it sorted 1 more line." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lines to sort (2)" })).toBeVisible();

  // Interest is income; the Zelle is owner money.
  await page.getByRole("button", { name: "Sort INTEREST PAID, Money in $15.00" }).click();
  const interest = page.getByRole("form", { name: "Sort INTEREST PAID" });
  await expect(interest.getByRole("radio", { name: /^Expense/ })).toHaveCount(0);
  await interest.getByRole("radio", { name: /^Income/ }).check();
  await interest.getByLabel("Income account").selectOption({ label: "7000 Interest earned" });
  await interest.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "INTEREST PAID: saved as income." })).toBeVisible();
  await page.getByRole("button", { name: "Sort ZELLE TO FAKE OWNER, Money out $300.00" }).click();
  const zelle = page.getByRole("form", { name: "Sort ZELLE TO FAKE OWNER" });
  await zelle.getByRole("radio", { name: /^Owner money/ }).check();
  await zelle.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("All sorted. Nice work.")).toBeVisible();

  // All lines, with what each became.
  await page.getByRole("button", { name: "All lines" }).click();
  await expect(page.getByText(/Expense: Supplies \(oils, lotions, linens\) \(by your rule\)/)).toHaveCount(2);
  await expectAccessible(page, "all bank lines");

  // Reconcile: the ending balance agrees with the lines.
  await page.getByLabel("Ending balance on the statement").fill("-336.98");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByText("Difference")).toBeVisible();
  await page.getByRole("button", { name: /^Reconcile through/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /Reconciled through/ })).toBeVisible();
  await expect(page.getByText("Reconciled", { exact: false }).first()).toBeVisible();
  await expectAccessible(page, "bank reconciled");
  await narrowAndZoomed(page);

  // The report: totals and the four lines cleared.
  await page.getByRole("link", { name: /^Report for/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Reconciliation through/ })).toBeVisible();
  await expect(page.getByRole("table", { name: "Cleared (4)" })).toBeVisible();
  await expect(page.getByRole("row", { name: /ZELLE TO FAKE OWNER/ })).toContainText("Owner money");
  await expectAccessible(page, "reconciliation report");
  await narrowAndZoomed(page);

  // Undo the reconciliation; the rule can be removed.
  await page.goBack();
  await page.getByRole("button", { name: /^Undo the reconciliation for/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "is undone" })).toBeVisible();
  await expect(page.getByText("“fake office store”")).toBeVisible();
  await page.getByRole("button", { name: "Remove the rule for fake office store" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Removed the rule for "fake office store"' })).toBeVisible();
});
