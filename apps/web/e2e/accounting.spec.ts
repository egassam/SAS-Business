import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function snap(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${dir}/${info.project.name}-${name}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Two fake sales through the API (the checkout screens are tested elsewhere). */
async function seedSales(page: Page) {
  await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    const b = me.businesses[0].id;
    const post = (url: string, body: object) =>
      fetch(`/api/businesses/${b}${url}`, { method: "POST", headers: { "content-type": "application/json", "x-sas-request": "1" }, body: JSON.stringify(body) }).then((r) => r.json());
    const client = await post("/clients", { name: "Jamie Rivera" });
    await post("/sales", { clientId: client.id, lines: [{ kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false }], tipCents: 1500, payments: [{ method: "cash", amountCents: 10500 }] });
    await post("/sales", { clientId: client.id, lines: [{ kind: "service", name: "90-minute massage", unitCents: 13000, quantity: 1, taxable: false }], payments: [{ method: "venmo", amountCents: 13000 }] });
  });
}

test("accounting: expenses and one-tap reports", async ({ page }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await seedSales(page);

  // The home screen's Accounting card opens Accounting (it used to say "Coming soon").
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home", exact: true }).click();
  const accountingCard = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Accounting" }) });
  await expect(accountingCard).not.toContainText("Coming soon");
  await accountingCard.getByRole("link", { name: "Open accounting" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Accounting" })).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Accounting and reports/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Accounting" })).toBeVisible();
  const glance = page.getByRole("region", { name: /so far$/ });
  await expect(glance).toContainText("Income$220.00"); // 90 + 130 (the tip is not income)
  await expectAccessible(page, "accounting home");
  await noHorizontalScroll(page);
  await snap(page, info, "accounting-home");

  // Add an expense, then correct it.
  await page.getByRole("link", { name: "Add or see expenses" }).click();
  await page.getByLabel("Amount in dollars").fill("45.99");
  await page.getByLabel("Category").selectOption({ label: "Supplies (oils, lotions, linens)" });
  await page.getByLabel("Paid to (optional)").fill("Massage Warehouse");
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByText("Added: $45.99 for Supplies (oils, lotions, linens).")).toBeVisible();
  await page.getByRole("button", { name: /^Change \$45\.99/ }).click();
  await expect(page.getByRole("heading", { name: "Change expense" })).toBeFocused();
  await page.getByLabel("Amount in dollars").fill("50");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved: $50.00 for Supplies (oils, lotions, linens).")).toBeVisible();
  await page.getByLabel("Amount in dollars").fill("1200");
  await page.getByLabel("Category").selectOption({ label: "Rent or space" });
  await page.getByLabel("Paid with").selectOption({ label: "Bank transfer" });
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("heading", { name: /This month: \$1,250\.00/ })).toBeVisible();
  await expectAccessible(page, "expenses");
  await noHorizontalScroll(page);
  await snap(page, info, "accounting-expenses");
  await page.getByRole("button", { name: /^Remove \$1,200\.00/ }).click();
  await page.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page.getByRole("heading", { name: /This month: \$50\.00/ })).toBeVisible();

  // Profit and loss: one tap.
  await page.getByRole("link", { name: "Accounting", exact: true }).click();
  await page.getByRole("link", { name: /Profit and loss/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Profit and loss" })).toBeVisible();
  const pl = page.getByRole("table", { name: "Income" });
  await expect(pl.getByRole("row", { name: /Services.*\$220\.00/ })).toBeVisible();
  await expect(pl.getByRole("row", { name: /Total income.*\$220\.00/ })).toBeVisible();
  await expect(page.getByRole("table", { name: "Profit" }).getByRole("row", { name: /Net profit.*\$170\.00/ })).toBeVisible();
  await expect(page.getByRole("table", { name: "Collected but not income" }).getByRole("row", { name: /Tips.*\$15\.00/ })).toBeVisible();
  await expectAccessible(page, "profit and loss");
  await noHorizontalScroll(page);
  await snap(page, info, "accounting-profit-loss");

  // Download for Excel.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download for Excel (CSV)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^profit-loss-\d{4}-\d{2}-01-to-\d{4}-\d{2}-\d{2}\.csv$/);

  // Other periods are one tap too.
  await page.getByRole("button", { name: "Last month" }).click();
  await expect(page.getByRole("button", { name: "Last month" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("table", { name: "Income" }).getByRole("row", { name: /Total income.*\$0\.00/ })).toBeVisible();

  // Month by month (with chart), money in and out, and top clients.
  await page.getByRole("link", { name: "Accounting", exact: true }).click();
  await page.getByRole("link", { name: /Month by month/ }).click();
  await expect(page.getByRole("img", { name: "Income and expenses by month" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Each month" }).getByRole("row", { name: /Total.*\$220\.00.*\$50\.00.*\$170\.00/ })).toBeVisible();
  await expectAccessible(page, "month by month");
  await noHorizontalScroll(page);
  await snap(page, info, "accounting-monthly");

  await page.getByRole("link", { name: "Accounting", exact: true }).click();
  await page.getByRole("link", { name: /Money in and out/ }).click();
  const methods = page.getByRole("table", { name: "By payment method" });
  await expect(methods.getByRole("row", { name: /Cash.*\$105\.00/ })).toBeVisible();
  await expect(methods.getByRole("row", { name: /Venmo.*\$130\.00/ })).toBeVisible();
  await expectAccessible(page, "money in and out");
  await noHorizontalScroll(page);

  await page.getByRole("link", { name: "Accounting", exact: true }).click();
  await page.getByRole("link", { name: /Top clients/ }).click();
  await expect(page.getByRole("table", { name: /Top 25/ }).getByRole("row", { name: /Jamie Rivera/ })).toBeVisible();
  await expectAccessible(page, "top clients");
});
