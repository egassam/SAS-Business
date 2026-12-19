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
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();
  await page.getByRole("link", { name: "Jamie Rivera" }).click();
  const prices = page.getByRole("region", { name: "This client's prices" });
  await expect(prices).toContainText("Jamie Rivera pays the usual prices.");
  await prices.getByRole("button", { name: "Set Jamie Rivera's prices" }).click();
  await prices.getByLabel("Signature massage", { exact: true }).fill("55");
  await prices.getByRole("button", { name: "Save prices" }).click();
  await expect(prices).toContainText("Signature massage: $55.00 (usually $70.00)");
  const clientUrl = page.url();

  // Balances brought over from QuickBooks: credit, and what an organization owes; only clients already in the app.
  await page.goto("/import");
  await page.getByLabel("Files to import").setInputFiles({ name: "Customer Balance Summary.csv", mimeType: "text/csv", buffer: Buffer.from(BALANCES) });
  const imp = page.getByRole("region", { name: "Balances (credit and what clients owe)" });
  await expect(imp).toContainText("1 credit ($125.00) and 1 owed balance ($640.00); 1 not in your client list (left out).");
  await imp.getByText("Check and fix").click();
  await expect(imp).toContainText("Pat Morgan: $40.00 credit");
  await expect(imp).toContainText("Not in your client list");
  await expect(imp).toContainText("Lakeside Senior Center: owes $640.00");
  await expectAccessible(page, "credit import");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Import this file" }).click();
  await expect(imp).toContainText("1 credit ($125.00) and 1 owed balance ($640.00) imported. 1 name not in your client list, left out.");

  // The client list shows balances, and can show just who owes you.
  await page.goto("/clients");
  const lakeside = page.getByRole("link", { name: /Lakeside Senior Center/ });
  await expect(lakeside).toContainText("Owes $640.00");
  await expect(page.getByRole("link", { name: /Jamie Rivera/ })).toContainText("Credit $125.00");
  await page.getByLabel("Show").selectOption({ label: "Owes you money" });
  await expect(page.getByRole("status").filter({ hasText: "shown" })).toHaveText("1 of 2 shown, owing you $640.00 in all");
  await expect(page.getByRole("link", { name: /Jamie Rivera/ })).toHaveCount(0);
  await expectAccessible(page, "client list with balances");
  await noHorizontalScroll(page);
  await lakeside.click();
  const balance = page.getByRole("region", { name: "Balance" });
  await expect(balance.getByRole("definition").first()).toHaveText("$640.00");
  await expect(balance).toContainText("$640.00 on 1 unpaid invoice.");
  await balance.getByRole("link", { name: "See unpaid invoices" }).click();
  await expect(page.getByText(/Carried over from your old program/)).toBeVisible();

  await page.goto(clientUrl);
  const credit = page.getByRole("region", { name: "Account credit" });
  await expect(credit).toContainText("$125.00 on Jamie Rivera's account");
  const jamieBalance = page.getByRole("region", { name: "Balance" });
  await expect(jamieBalance).toContainText("Account credit$125.00");
  await expect(jamieBalance).toContainText("Owes you$0.00");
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

  // Credit that doesn't cover the sale: all of it is used and the rest goes on another payment by itself.
  await page.goto(`/checkout?clientId=${clientUrl.split("/").pop()}`);
  await page.getByLabel("Add a service").selectOption({ label: "Signature massage ($70.00)" });
  await page.getByLabel("Add a service").selectOption({ label: "Signature massage ($70.00)" });
  await expect(page.getByRole("button", { name: "Complete sale · $110.00" })).toBeVisible();
  await page.getByRole("radio", { name: "Account credit ($70.00)" }).check();
  await expect(page.getByLabel("Amount for payment 1")).toHaveValue("70.00");
  await expect(page.getByLabel("Amount for payment 2")).toHaveValue("");
  await expect(page.getByText("Left empty, it's the rest: $40.00.")).toBeVisible();
  await expect(page.getByText("Paid so far $110.00 of $110.00.")).toBeVisible();
  await expectAccessible(page, "checkout split with account credit");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Complete sale · $110.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt #/ })).toBeVisible();
  await page.goto(clientUrl);
  await expect(credit).toContainText("$0.00 on Jamie Rivera's account");
});
