import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const firstOfMonthAgo = (n: number) => {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10);
};
// A 1x1 PNG, as a phone photo stand-in.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("accounting extras: repeating rent, receipt photos, mileage log", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await page.goto("/accounting/expenses");
  await expect(page.getByRole("heading", { level: 1, name: "Expenses" })).toBeVisible();

  // Rent every month, starting two months ago: three added at once.
  await page.getByLabel("Amount in dollars").fill("1200");
  await page.getByLabel("Date", { exact: true }).fill(firstOfMonthAgo(2));
  await page.getByLabel("Category").selectOption({ label: "Rent or space" });
  await page.getByLabel("Paid with").selectOption({ label: "Bank transfer" });
  await page.getByLabel("Paid to (optional)").fill("Main St Properties");
  await page.getByLabel("Repeats").selectOption({ label: "Every month" });
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("status").filter({ hasText: "every month on the 1st. 3 added so far." })).toBeVisible();
  const repeats = page.getByRole("region", { name: "Repeating expenses" });
  await expect(repeats).toContainText("Every month on the 1st");
  await expect(repeats).toContainText("Next:");
  await expect(page.getByRole("region", { name: /This month/ })).toContainText("Repeating");

  // A rent increase, from now on.
  await repeats.getByRole("button", { name: /Change amount/ }).click();
  await repeats.getByLabel("New amount in dollars").fill("1300");
  await repeats.getByRole("button", { name: "Save new amount" }).click();
  await expect(page.getByRole("status").filter({ hasText: "From now on: $1,300.00." })).toBeVisible();
  await expect(repeats).toContainText("$1,300.00");

  // A receipt photo on a one-time expense.
  await page.getByLabel("Amount in dollars").fill("45.99");
  await page.getByLabel("Date", { exact: true }).fill(today);
  await page.getByLabel("Category").selectOption({ label: "Supplies (oils, lotions, linens)" });
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added: $45.99" })).toBeVisible();
  await page.getByLabel(/Add receipt photo or PDF for \$45\.99/).setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("status").filter({ hasText: "Receipt added to $45.99" })).toBeVisible();
  const thumb = page.getByRole("img", { name: /Receipt 1 for \$45\.99/ });
  await expect(thumb).toBeVisible();
  await expect(page.getByRole("link", { name: /Receipt 1 for \$45\.99/ })).toHaveAttribute("href", /\/receipts\//);
  await expectAccessible(page, "expenses with repeats and a receipt");
  await noHorizontalScroll(page);

  // Mileage log.
  await page.goto("/accounting");
  await page.getByRole("link", { name: "Mileage log", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mileage log" })).toBeVisible();
  await page.getByLabel("Cents per mile").fill("72.5");
  await page.getByRole("button", { name: "Save rate" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rate saved: 72.5¢ a mile" })).toBeVisible();
  await page.getByLabel("Miles", { exact: true }).fill("12.3");
  await page.getByRole("checkbox", { name: "Round trip (double the miles)" }).check();
  await page.getByLabel("Where and why").fill("Home visit");
  await expect(page.getByText("24.6 miles at 72.5¢ = $17.84")).toBeVisible();
  await page.getByRole("button", { name: "Log trip" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Logged: 24.6 miles" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /This year: 24\.6 miles, \$17\.84/ })).toBeVisible();
  await expectAccessible(page, "mileage log");
  await noHorizontalScroll(page);
  await page.getByRole("link", { name: /Mileage log report/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mileage log" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Home visit/ })).toContainText("24.6");
  await expectAccessible(page, "mileage report");
});
