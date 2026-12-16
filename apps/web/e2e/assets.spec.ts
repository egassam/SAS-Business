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

// Fake asset, fake loan, fake statement only.
test("assets and loans: buy, depreciate and sell an asset; a loan with its schedule, a payment, and a bank line that pays it", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  await page.goto("/accounting/books");
  await page.getByRole("link", { name: /^Equipment and other assets/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Equipment and other assets" })).toBeVisible();
  const today = await page.getByLabel("Put to use on").inputValue();
  const bought = `${plusDays(today, -100).slice(0, 7)}-15`;
  await page.getByLabel("What it is", { exact: true }).fill("Fake massage table");
  await page.getByLabel("Put to use on").fill(bought);
  await page.getByLabel("Cost", { exact: true }).fill("1200");
  await page.getByLabel("Useful life (years)").fill("5");
  await page.getByLabel("Paid for from").selectOption({ label: "1000 Checking" });
  await expectAccessible(page, "adding an asset");
  await page.getByRole("button", { name: "Add asset" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added Fake massage table: $1,200.00, Straight-line." })).toBeVisible();
  await expect(page.getByText(/Depreciated \$[\d,.]+ · Worth \$[\d,.]+ in the books/)).toBeVisible();
  await page.getByRole("button", { name: "Show depreciation by year for Fake massage table" }).click();
  await expect(page.getByRole("list", { name: "Depreciation by year for Fake massage table" })).toBeVisible();
  await expectAccessible(page, "assets");
  await narrowAndZoomed(page);

  await page.getByRole("button", { name: "Sell or throw out Fake massage table" }).click();
  const sell = page.getByRole("form", { name: "Sell or throw out Fake massage table" });
  await sell.getByLabel("What you got for it").fill("1500");
  await expect(sell.getByLabel("Money went into")).not.toHaveValue("");
  await sell.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Fake massage table: a gain of \$[\d,.]+ is in the books\./ })).toBeVisible();
  await expect(page.getByText(/Sold or thrown out .* for \$1,500\.00: a gain of/)).toBeVisible();

  // A loan: the payment is worked out, the schedule shown, a payment split.
  await page.goto("/accounting/books/loans");
  await expect(page.getByRole("heading", { level: 1, name: "Loans" })).toBeVisible();
  const start = plusDays(today, -40);
  await page.getByLabel("Lender or what it's for").fill("Fake Bank van loan");
  await page.getByLabel("Amount borrowed").fill("20000");
  await page.getByLabel("Yearly interest rate (%)").fill("6");
  await page.getByLabel("Loan date").fill(start);
  await page.getByLabel("Number of monthly payments").fill("36");
  await page.getByLabel("First payment due").fill(plusDays(start, 30));
  await expect(page.getByText("Leave empty to use $608.44, worked out from the amount, rate and months.")).toBeVisible();
  await page.getByLabel("The money went").selectOption({ label: "Into 1000 Checking" });
  await expectAccessible(page, "adding a loan");
  await page.getByRole("button", { name: "Add loan" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added Fake Bank van loan: $20,000.00 at 6%." })).toBeVisible();
  await expect(page.getByText("Fake Bank van loan · $20,000.00 owed")).toBeVisible();
  await page.getByRole("button", { name: "Show payment schedule for Fake Bank van loan" }).click();
  await expect(page.getByRole("table", { name: "Payment schedule for Fake Bank van loan" }).getByRole("row")).toHaveCount(37);
  await expectAccessible(page, "loans with the schedule");
  await narrowAndZoomed(page);

  await page.getByRole("button", { name: "Record a payment on Fake Bank van loan" }).click();
  const pay = page.getByRole("form", { name: "Record a payment on Fake Bank van loan" });
  await expect(pay.getByLabel("Amount")).toHaveValue("608.44");
  await pay.getByRole("button", { name: "Save payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Paid $608.44 on Fake Bank van loan: $100.00 interest, $508.44 principal." })).toBeVisible();

  // A bank line pays it.
  const [y, m, d] = today.split("-");
  const csv = ["Date,Description,Amount", `${m}/${d}/${y},FAKE BANK VAN LOAN,-500.00`].join("\n");
  await page.goto("/accounting/books/bank");
  await page.getByLabel("Statement file").setInputFiles({ name: "fake-checking.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Bring in 1 line to Checking" }).click();
  await page.getByRole("button", { name: "Sort FAKE BANK VAN LOAN, Money out $500.00" }).click();
  const sort = page.getByRole("form", { name: "Sort FAKE BANK VAN LOAN" });
  await sort.getByRole("radio", { name: /^Loan payment/ }).check();
  await expect(sort.getByLabel("Loan", { exact: true })).toHaveValue(/.+/);
  await expectAccessible(page, "sorting a line to a loan");
  await sort.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "FAKE BANK VAN LOAN: saved as a payment on Fake Bank van loan." })).toBeVisible();
  await page.goto("/accounting/books/loans");
  await expect(page.getByText(/\$500\.00 \(\$[\d.]+ interest, \$[\d.]+ principal\) from 1000 Checking \(from a bank line\)/)).toBeVisible();
});
