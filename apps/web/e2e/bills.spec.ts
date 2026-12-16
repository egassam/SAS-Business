import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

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

// Fake vendor, fake tax ID, fake statement only.
test("bills: a 1099 vendor, a bill with two lines, part payment, a bank line pays the rest, and the reports", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // A vendor who gets a 1099, with a tax ID only the owner sees whole.
  await page.goto("/accounting/books");
  await page.getByRole("link", { name: /^Vendors/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Vendors" })).toBeVisible();
  await page.getByLabel("Name").fill("Fake Linen Co");
  await page.getByRole("checkbox", { name: /Gets a 1099/ }).check();
  await page.getByLabel(/Tax ID: SSN or EIN/).fill("12-345");
  await page.getByRole("button", { name: "Add vendor" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Enter the tax ID as 9 digits" }).first()).toBeVisible();
  await page.getByLabel(/Tax ID: SSN or EIN/).fill("12-3456789");
  await page.getByRole("button", { name: "Add vendor" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added Fake Linen Co." })).toBeVisible();
  await expect(page.getByText("Gets a 1099 · Tax ID ending 6789")).toBeVisible();
  await expectAccessible(page, "vendors");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Show tax ID for Fake Linen Co" }).click();
  await expect(page.getByText(/12-3456789 \(as an EIN\)/)).toBeVisible();

  // A bill due in two days, for laundry and supplies.
  await page.goto("/accounting/books/bills");
  await expect(page.getByRole("heading", { level: 1, name: "Bills to pay" })).toBeVisible();
  await expect(page.getByText("No bills to pay.")).toBeVisible();
  await page.getByLabel("Vendor", { exact: true }).selectOption({ label: "Fake Linen Co" });
  const today = await page.getByLabel("Bill date").inputValue();
  await page.getByLabel("Due date").fill(plusDays(today, 2));
  await page.getByLabel("Bill or invoice number (optional)").fill("INV-1001");
  await page.getByLabel("Category", { exact: true }).selectOption({ label: "Laundry and cleaning" });
  await page.getByLabel("Amount", { exact: true }).fill("300");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Category, line 2").selectOption({ label: "Supplies (oils, lotions, linens)" });
  await page.getByLabel("Amount, line 2").fill("100");
  await expectAccessible(page, "adding a bill");
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added: $400.00 bill from Fake Linen Co" })).toBeVisible();
  await expect(page.getByText("Due soon", { exact: true })).toBeVisible();
  await expectAccessible(page, "bills to pay");
  await narrowAndZoomed(page);

  // The home screen says so.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "1 bill to pay" })).toBeVisible();
  await expectAccessible(page, "home with bills due");
  await page.getByRole("link", { name: "See bills" }).click();

  // Pay part now, from checking.
  await page.getByRole("button", { name: "Pay the $400.00 bill from Fake Linen Co" }).click();
  const pay = page.getByRole("form", { name: "Pay the bill from Fake Linen Co" });
  await expect(pay.getByLabel("Amount")).toHaveValue("400.00");
  await pay.getByLabel("Amount").fill("100");
  await expect(pay.getByLabel("Paid from")).not.toHaveValue("");
  await expectAccessible(page, "paying a bill");
  await pay.getByRole("button", { name: "Save payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Paid $100.00 on the bill from Fake Linen Co. $300.00 left to pay." })).toBeVisible();
  await expect(page.getByText(/Paid \$100\.00 on .* from 1000 Checking/)).toBeVisible();

  // The rest shows on the bank statement: sorted as paying the bill.
  const [y, m, d] = today.split("-");
  const csv = ["Date,Description,Amount", `${m}/${d}/${y},FAKE LINEN CO,-300.00`].join("\n");
  await page.goto("/accounting/books/bank");
  await page.getByLabel("Statement file").setInputFiles({ name: "fake-checking.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Bring in 1 line to Checking" }).click();
  await page.getByRole("button", { name: "Sort FAKE LINEN CO, Money out $300.00" }).click();
  const sort = page.getByRole("form", { name: "Sort FAKE LINEN CO" });
  await sort.getByRole("radio", { name: /^Pays a bill/ }).check();
  await expect(sort.getByRole("radio", { name: /Fake Linen Co, \$300\.00 left/ })).toBeChecked();
  await expectAccessible(page, "sorting a line to a bill");
  await sort.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "FAKE LINEN CO: saved as a payment on the bill from Fake Linen Co." })).toBeVisible();

  await page.goto("/accounting/books/bills");
  await expect(page.getByText("No bills to pay.")).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Paid", { exact: true })).toBeVisible();
  await expect(page.getByText(/Paid \$300\.00 on .* \(from a bank line\)/)).toBeVisible();

  // Reports: nothing unpaid; the 1099 total counts both payments.
  await page.goto("/accounting/books/bills-aging");
  await expect(page.getByText(/No unpaid bills on/)).toBeVisible();
  await expectAccessible(page, "unpaid bills by age");
  await narrowAndZoomed(page);
  await page.goto("/accounting/books/vendor-1099");
  await page.getByLabel("Year").selectOption(y!);
  await expect(page.getByText("Fake Linen Co · $400.00")).toBeVisible();
  await expect(page.getByText("Under the amount: no 1099 needed")).toBeVisible();
  await expectAccessible(page, "1099 totals");
  await narrowAndZoomed(page);
});
