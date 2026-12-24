import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("invoice follow-ups: overdue reminders, a monthly repeat, a reminder now, and unpaid by age", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // Email from the local test mail server.
  await page.goto("/email");
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("test-password");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  await page.goto("/clients");

  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByLabel("Email (optional)").fill("billing@lakeside.example");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();

  // Settings: reminders 3 and 14 days after the due date.
  await page.goto("/invoices");
  await page.getByRole("heading", { name: "Invoice settings" }).click();
  const reminders = page.getByRole("group", { name: "Overdue reminders" });
  await reminders.getByRole("checkbox", { name: "3 days late" }).check();
  await reminders.getByRole("checkbox", { name: "14 days late" }).check();
  await page.getByRole("button", { name: "Save invoice settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expectAccessible(page, "invoice settings with reminders");
  await noHorizontalScroll(page);

  // An invoice, emailed.
  await page.getByRole("link", { name: "New invoice" }).click();
  await page.getByLabel("Client or organization").selectOption({ label: "Lakeside Senior Center" });
  await page.getByLabel("Service, line 1").selectOption({ label: "Something else (type it)" });
  await page.getByLabel("What it was, line 1").fill("Chair massage, monthly event");
  await page.getByLabel("Rate in dollars, line 1").fill("300");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Send by email" }).click();
  await expect(page.getByRole("status").filter({ hasText: "was emailed to billing@lakeside.example" })).toBeVisible();

  const followUps = page.getByRole("region", { name: "Follow-ups" });
  await expect(followUps).toContainText("Automatic reminders go out 3 and 14 days after the due date.");

  // Repeat it every month, emailed.
  await followUps.getByRole("button", { name: "Repeat this invoice" }).click();
  await page.getByLabel("How often").selectOption({ label: "Every month" });
  await page.getByRole("radio", { name: /Send it by email/ }).check();
  await expect(page.getByLabel("Email each invoice to")).toHaveValue("billing@lakeside.example");
  await expectAccessible(page, "repeat an invoice");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Save repeat" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Repeating every month\. The next one is made .* and emailed to billing@lakeside\.example\./ })).toBeVisible();
  await expect(followUps).toContainText(/Repeats every month\. Next: .*, emailed to billing@lakeside\.example\./);

  // A reminder by hand, then stop the automatic ones for this invoice.
  await followUps.getByRole("button", { name: "Send a reminder now" }).click();
  await expect(page.getByLabel("Email the reminder to")).toHaveValue("billing@lakeside.example");
  await page.getByRole("button", { name: "Send reminder" }).click();
  await expect(page.getByRole("status").filter({ hasText: "A reminder was emailed to billing@lakeside.example" })).toBeVisible();
  await followUps.getByRole("button", { name: "Stop automatic reminders" }).click();
  await expect(page.getByRole("status").filter({ hasText: "No more automatic reminders for this invoice." })).toBeVisible();
  await expect(followUps).toContainText("Automatic reminders are stopped for this invoice.");
  await expectAccessible(page, "invoice follow-ups");
  await noHorizontalScroll(page);

  // The list shows the repeat; unpaid by age shows who owes what.
  await page.goto("/invoices");
  await expect(page.getByRole("region", { name: "Repeating invoices" })).toContainText(/Lakeside Senior Center · \$300\.00/);
  await page.getByRole("link", { name: "Unpaid by age" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Unpaid by age" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Lakeside Senior Center · \$300\.00/ })).toContainText("not yet due");
  await expectAccessible(page, "unpaid by age");
  await noHorizontalScroll(page);
});
