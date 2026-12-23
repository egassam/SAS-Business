import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

async function snap(page: Page, info: TestInfo, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png` });
}

test("checks out a visit with a product, tip, cash and Venmo, then refunds and closes the day", async ({ page }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // Price the 60-minute massage.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Services/ }).click();
  await page.getByRole("button", { name: "Change price, who does it or forms for 60-minute massage" }).click();
  await page.getByLabel("Price of 60-minute massage in dollars").fill("90");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "now costs $90.00" })).toBeVisible();

  // Venmo, sales tax, and a product.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Payments, packages and products/ }).click();
  await page.getByLabel("Venmo username (optional)").fill("@Healing-Hands");
  await page.getByLabel("Sales tax rate in percent").fill("8.25");
  await page.getByRole("button", { name: "Save payment settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment settings saved." })).toBeVisible();
  await page.getByLabel("Product name").fill("Massage oil");
  await page.getByLabel("Price in dollars", { exact: true }).fill("15.99");
  await page.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByText(/Massage oil · \$15\.99 · taxable/)).toBeVisible();
  await expectAccessible(page, "payments and products");

  // Today's visit.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: today, time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await page.getByRole("link", { name: "Check out" }).click();

  // Checkout: service prefilled, add oil, 20% tip. 90 + 15.99 + tax 1.32 + tip 18 = 125.31.
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await expect(page.getByLabel("Price for 60-minute massage")).toHaveValue("90.00");
  await page.getByLabel("Add a product").selectOption({ label: "Massage oil ($15.99)" });
  await page.getByRole("button", { name: "20%" }).click();
  await expect(page.locator("dd.total")).toHaveText("$125.31");

  // Split: $50 cash (given $60), the rest by Venmo with a QR code.
  await page.getByRole("button", { name: "Split into another payment" }).click();
  await page.getByLabel("Amount for payment 1").fill("50");
  await page.getByLabel("Cash given for payment 1 (optional)").fill("60");
  await expect(page.getByText("Change due: $10.00")).toBeVisible();
  await page.getByRole("group", { name: "Payment 2: how is it paid?" }).getByRole("radio", { name: "Venmo" }).check();
  await page.getByLabel("Amount for payment 2").fill("75.31");
  await expect(page.getByRole("img", { name: "QR code to pay $75.31 by Venmo" })).toBeVisible();
  await expect(page.getByRole("link", { name: "https://venmo.com/Healing-Hands?txn=pay&amount=75.31" })).toBeVisible();
  await expect(page.getByText("Paid so far $125.31 of $125.31.")).toBeVisible();
  await expectAccessible(page, "checkout");
  await page.getByRole("img", { name: "QR code to pay $75.31 by Venmo" }).scrollIntoViewIfNeeded();
  await snap(page, info, "10-checkout-venmo");
  await page.getByRole("button", { name: "Complete sale · $125.31" }).click();

  // Receipt.
  await expect(page.getByRole("heading", { level: 1, name: "Receipt #1" })).toBeVisible();
  await expect(page.getByText("Give change: $10.00")).toBeVisible();
  const receipt = page.getByRole("article", { name: "Receipt number 1" });
  await expect(receipt).toContainText("For Jamie Rivera");
  await expect(receipt).toContainText("Paid by Venmo");
  // A picture of the payment, for the business's records.
  await page.getByLabel(/^Add a picture/).setInputFiles({ name: "venmo.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await expect(page.getByText("Picture added.")).toBeVisible();
  await page.getByRole("button", { name: /^See picture/ }).click();
  await expect(page.getByRole("img", { name: /Picture 1 of the payment/ })).toBeVisible();
  await expectAccessible(page, "receipt");
  await snap(page, info, "11-receipt");

  // Refund $10 in cash.
  await page.getByRole("button", { name: "Refund" }).click();
  await page.getByLabel("Refund amount in dollars").fill("10");
  await page.getByRole("button", { name: "Record refund" }).click();
  await expect(page.getByRole("status").filter({ hasText: "$10.00 refunded by Cash." })).toBeVisible();
  await expect(receipt).toContainText("Refunded by Cash");

  // End of day: cash 50 - 10 = 40, Venmo 75.31, net 115.31.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  const summary = page.getByRole("region", { name: "End of day" });
  await expect(summary).toContainText("Cash$40.00");
  await expect(summary).toContainText("Venmo$75.31");
  await expect(summary).toContainText("Total taken in$115.31");
  await expectAccessible(page, "sales");
  await snap(page, info, "12-end-of-day");

  // The visit shows as paid, and cannot be checked out twice by accident.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page.getByRole("button", { name: /Jamie Rivera.*Paid/ })).toBeVisible();
});
