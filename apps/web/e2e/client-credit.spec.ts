import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

// QuickBooks Online "Customer Balance Summary", exported (fake data).
const BALANCES = ["Healing Hands Massage", "Customer Balance Summary", "All Dates", "", ",Total", "Jamie Rivera,-125.00", "Pat Morgan,-40.00", "Lakeside Senior Center,640.00", "TOTAL,475.00"].join("\n");

test("a client's own price fills in at checkout, and QuickBooks credit pays for it", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // A service at $70, and a client who pays $55 for it.
  await page.goto("/services");
  await page.getByLabel("Service name").fill("Signature massage");
  await page.getByLabel("Length in minutes").fill("60");
  await page.getByLabel("Price in dollars (optional)").fill("70");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Signature massage/ })).toBeVisible();
  await page.goto("/clients");
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();
  await page.getByRole("link", { name: "Jamie Rivera" }).click();
  const prices = page.getByRole("region", { name: "This client's prices" });
  await expect(prices).toContainText("Jamie Rivera pays the usual prices.");
  await prices.getByRole("button", { name: "Set Jamie Rivera's prices" }).click();
  await prices.getByLabel("Signature massage", { exact: true }).fill("55");
  await prices.getByRole("button", { name: "Save prices" }).click();
  await expect(prices).toContainText("Signature massage: $55.00 (usually $70.00)");
  const clientUrl = page.url();

  // Credit brought over from QuickBooks: only clients already in the app; owed balances aren't credit.
  await page.goto("/import");
  await page.getByLabel("Customer balance file (Excel or CSV)").setInputFiles({ name: "Customer Balance Summary.csv", mimeType: "text/csv", buffer: Buffer.from(BALANCES) });
  const imp = page.getByRole("region", { name: "Account credit from QuickBooks" });
  await expect(imp.getByRole("status").filter({ hasText: "with credit found" })).toContainText("1 client with credit found ($125.00); 1 not in your client list.");
  await expect(imp).toContainText("Pat Morgan ($40.00)");
  await expect(imp).toContainText("1 customer owes you money in QuickBooks");
  await expectAccessible(page, "credit import");
  await noHorizontalScroll(page);
  await imp.getByRole("button", { name: "Import 1 credit ($125.00)" }).click();
  await expect(imp.getByRole("status").filter({ hasText: "1 credit imported ($125.00)" })).toBeVisible();

  await page.goto(clientUrl);
  const credit = page.getByRole("region", { name: "Account credit" });
  await expect(credit).toContainText("$125.00 on Jamie Rivera's account");
  await expectAccessible(page, "client page with prices and credit");
  await noHorizontalScroll(page);

  // Checkout: her price fills in, and her credit pays.
  await page.goto(`/checkout?clientId=${clientUrl.split("/").pop()}`);
  await page.getByLabel("Add a service").selectOption({ label: "Signature massage ($70.00)" });
  await expect(page.getByLabel("Price for Signature massage")).toHaveValue("55.00");
  await expect(page.getByText("This client's price.")).toBeVisible();
  await page.getByRole("radio", { name: "Account credit ($125.00)" }).check();
  await expect(page.getByText("$125.00 is on this client's account.")).toBeVisible();
  await page.getByRole("button", { name: "Complete sale · $55.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt #/ })).toBeVisible();
  await expect(page.getByText("Paid by Account credit")).toBeVisible();

  await page.goto(clientUrl);
  await expect(credit).toContainText("$70.00 on Jamie Rivera's account");
  await credit.getByText(/History/).click();
  await expect(credit).toContainText("−$55.00 · Used");
  await expect(credit).toContainText("+$125.00 · Balance brought over");
});
