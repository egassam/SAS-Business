import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

/** A made-up picture of a check (one pixel). */
const CHECK = { name: "check.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") };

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
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByLabel("Email (optional)").fill("billing@lakeside.example");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();

  // The service she bills by the hour.
  await page.goto("/services");
  await page.getByLabel("Service name").fill("Chair massage, per hour");
  await page.getByLabel("Length in minutes").fill("60");
  await page.getByLabel("Price in dollars (optional)").fill("75");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Chair massage, per hour/ })).toBeVisible();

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
  // Each line: the date, a service from the list (its rate fills in), and the hours.
  const monday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  await expect(page.getByLabel("Date, line 1")).toHaveValue(monday);
  // Saving without a service says what is wrong.
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("alert")).toContainText("Line 1: choose a service.");
  await page.getByLabel("Service, line 1").selectOption({ label: "Chair massage, per hour ($75.00)" });
  await expect(page.getByLabel("Rate in dollars, line 1")).toHaveValue("75.00");
  await page.getByLabel("Quantity or hours, line 1").fill("4");
  await page.getByLabel("Private notes, line 1").fill("Pay Dana 2 hrs, Lee 2 hrs");
  // Anything else is typed in; a new line starts on the same date.
  await page.getByRole("button", { name: "Add a line" }).click();
  await expect(page.getByLabel("Date, line 2")).toHaveValue(monday);
  await page.getByLabel("Service, line 2").selectOption({ label: "Something else (type it)" });
  await page.getByLabel("What it was, line 2").fill("Travel");
  await page.getByLabel("Rate in dollars, line 2").fill("20");
  await expect(page.locator("dl.totals")).toContainText("$320.00");
  await expectAccessible(page, "new invoice form");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Save draft" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const doc = page.getByRole("article", { name: "Draft invoice" });
  await expect(doc).toContainText("Chair massage, per hour");
  await expect(doc.getByRole("columnheader", { name: "Date" })).toBeVisible();
  // Private notes show in the app only, never on the invoice itself.
  await expect(page.getByRole("region", { name: "Private notes" })).toContainText("Pay Dana 2 hrs, Lee 2 hrs");
  await expect(doc).not.toContainText("Pay Dana");
  await expect(doc).toContainText("4 × $75.00");
  await expect(doc).toContainText("Zelle: pay@healinghands.example");

  // Mark it as sent (to print and mail): it gets the number.
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked as sent: INV-1042." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "INV-1042" })).toBeVisible();
  await expect(page.getByText("$320.00 still owed")).toBeVisible();
  // The invoice as a PDF, to mail or attach.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download PDF" }).click();
  expect((await download).suggestedFilename()).toBe("INV-1042.pdf");

  // A check for part of it, then Zelle for the rest.
  await page.getByRole("button", { name: "Record a payment" }).click();
  await page.getByLabel("Amount in dollars").fill("200");
  await page.getByLabel("Check number (optional)").fill("5521");
  // With a picture of the check.
  await page.getByLabel("Add a picture (optional)").setInputFiles(CHECK);
  await expect(page.getByText("Picture ready. It's saved with the payment.")).toBeVisible();
  await expectAccessible(page, "recording a payment with a picture");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Save payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment of $200.00 recorded. $120.00 is still owed. The picture was added." })).toBeVisible();
  const payments = page.getByRole("region", { name: "Payments" });
  await payments.getByRole("button", { name: /^See picture/ }).click();
  const seen = payments.getByRole("img", { name: /Picture 1 of the payment of \$200\.00/ });
  await expect.poll(() => seen.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  // Another one later, then taken off again.
  await payments.getByLabel(/^Add another picture/).setInputFiles(CHECK);
  await expect(payments.getByText("Picture added.")).toBeVisible();
  await payments.getByRole("button", { name: /^Remove picture 2/ }).click();
  await payments.getByRole("button", { name: "Yes, remove the picture" }).click();
  await expect(payments.getByText("Picture removed.")).toBeVisible();
  await expect(payments.getByRole("button", { name: /^Remove picture/ })).toHaveCount(1);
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
  await expect(page.getByLabel("Service, line 1")).toHaveValue(/.+/);
  await expect(page.getByLabel("What it was, line 2")).toHaveValue("Travel");
  await page.getByLabel("Quantity or hours, line 1").fill("3");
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
