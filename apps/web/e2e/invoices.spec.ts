import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("invoices: a weekly invoice to an organization, sent, paid in two parts, and copied for next week", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // The organization is a client.
  await page.goto("/clients");
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByLabel("Email (optional)").fill("billing@lakeside.example");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();

  // Settings: continue the numbering from QuickBooks, and say how to pay.
  await page.goto("/more");
  await page.getByRole("link", { name: /^Invoices/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible();
  await expect(page.getByText("Nobody owes you anything right now.")).toBeVisible();
  await page.getByRole("heading", { name: "Invoice settings" }).click();
  await page.getByLabel("Next invoice number").fill("1042");
  await page.getByLabel("How to pay (optional)").fill("Make checks payable to Healing Hands Massage.\nZelle: pay@healinghands.example");
  await page.getByRole("button", { name: "Save invoice settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The next invoice will be INV-1042." })).toBeVisible();
  await expectAccessible(page, "invoices list and settings");
  await noHorizontalScroll(page);

  // A new invoice with two lines.
  await page.getByRole("link", { name: "New invoice" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "New invoice" })).toBeVisible();
  await page.getByLabel("Client or organization").selectOption({ label: "Lakeside Senior Center" });
  await page.getByLabel("Address or attention line (optional)").fill("Attn: Accounts Payable\n100 Lake Rd");
  // Saving with a missing price says what is wrong.
  await page.getByLabel("Description, line 1").fill("Chair massage, Monday 9 AM to 1 PM");
  await page.getByLabel("Quantity, line 1").fill("4");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("alert")).toContainText("Line 1: enter the price in dollars");
  await page.getByLabel("Price each in dollars, line 1").fill("75");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Description, line 2").fill("Travel");
  await page.getByLabel("Price each in dollars, line 2").fill("20");
  await expect(page.locator("dl.totals")).toContainText("$320.00");
  await expectAccessible(page, "new invoice form");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Save draft" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const doc = page.getByRole("article", { name: "Draft invoice" });
  await expect(doc).toContainText("Chair massage, Monday 9 AM to 1 PM");
  await expect(doc).toContainText("4 × $75.00");
  await expect(doc).toContainText("Zelle: pay@healinghands.example");

  // Mark it as sent (to print and mail): it gets the number.
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked as sent: INV-1042." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "INV-1042" })).toBeVisible();
  await expect(page.getByText("$320.00 still owed")).toBeVisible();

  // A check for part of it, then Zelle for the rest.
  await page.getByRole("button", { name: "Record a payment" }).click();
  await page.getByLabel("Amount in dollars").fill("200");
  await page.getByLabel("Check number (optional)").fill("5521");
  await page.getByRole("button", { name: "Save payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment of $200.00 recorded. $120.00 is still owed." })).toBeVisible();
  await expect(page.getByRole("article", { name: "INV-1042" })).toContainText("(5521)");
  await expectAccessible(page, "invoice with a part payment");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Record a payment" }).click();
  await expect(page.getByLabel("Amount in dollars")).toHaveValue("120.00");
  await page.getByLabel("Paid by").selectOption({ label: "Zelle" });
  await page.getByRole("button", { name: "Save payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "INV-1042 is paid in full." })).toBeVisible();
  await expect(page.getByText("Paid in full", { exact: true })).toBeVisible();

  // Copy for next week: a new draft with the same lines.
  await page.getByRole("button", { name: "Copy for next time" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Copied as a new draft" })).toBeVisible();
  await page.getByRole("link", { name: "Change" }).click();
  await expect(page.getByLabel("Description, line 1")).toHaveValue("Chair massage, Monday 9 AM to 1 PM");
  await page.getByLabel("Description, line 1").fill("Chair massage, Monday 9 AM to 12 PM");
  await page.getByLabel("Quantity, line 1").fill("3");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("article", { name: "Draft invoice" })).toContainText("$245.00");

  // The list: one paid, one draft; the client page links to them.
  await page.getByRole("link", { name: "Invoices" }).first().click();
  await page.getByRole("button", { name: "Drafts" }).click();
  await expect(page.getByRole("link", { name: /Draft invoice · Lakeside Senior Center/ })).toBeVisible();
  await page.getByRole("button", { name: "Paid and void" }).click();
  await expect(page.getByRole("link", { name: /INV-1042 · Lakeside Senior Center/ })).toContainText("Paid");
  await expectAccessible(page, "invoices list, paid");
  await noHorizontalScroll(page);

  // Profit and loss counts the invoice as income.
  await page.goto("/accounting/reports/profit-loss");
  await expect(page.getByRole("row", { name: /Invoices/ })).toContainText("$320.00");
});
