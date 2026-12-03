import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function snap(page: Page, info: TestInfo, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png` });
}

test("quick sale: tap products and a package, charge, and pay", async ({ page }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // Things to sell.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Payments, packages and products/ }).click();
  for (const [name, price] of [["Massage oil", "15.99"], ["Hot stone add-on", "20"]] as const) {
    await page.getByLabel("Product name").fill(name);
    await page.getByLabel("Price in dollars", { exact: true }).fill(price);
    await page.getByRole("button", { name: "Add product" }).click();
    await expect(page.getByRole("status").filter({ hasText: `${name} was added.` })).toBeVisible();
  }
  await page.getByLabel("Package name").fill("5-pack");
  await page.getByLabel("Number of sessions").fill("5");
  await page.getByLabel("Package price in dollars").fill("425");
  await page.getByRole("button", { name: "Add package" }).click();
  await expect(page.getByText(/5-pack · 5 sessions/)).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Clients" })).toBeVisible();
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Jamie Rivera");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();

  // Quick sale: two oils and the 5-pack.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "Quick sale" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Quick sale" })).toBeVisible();
  await page.getByRole("button", { name: /^Add Massage oil \$15\.99/ }).click();
  await page.getByRole("button", { name: /^Add Massage oil \$15\.99.*×1 in sale/ }).click();
  await page.getByRole("button", { name: /^Add 5-pack \$425\.00/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added 5-pack. 3 items, $456.98 before tax." })).toHaveCount(1);
  await page.getByRole("button", { name: "Charge $456.98" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose the client");
  await page.getByLabel(/Client \(needed for packages\)/).selectOption({ label: "Jamie Rivera" });
  await expectAccessible(page, "quick sale");
  await snap(page, info, "16-quick-sale");
  await page.getByRole("button", { name: "Charge $456.98" }).click();

  // Checkout has the cart; pay by Cash App.
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await expect(page.getByLabel("Price for Massage oil")).toHaveValue("15.99");
  await expect(page.getByLabel("Quantity").first()).toHaveValue("2");
  await page.getByRole("radio", { name: "Cash App" }).check();
  await page.getByRole("button", { name: "Complete sale · $456.98" }).click();
  const receipt = page.getByRole("article");
  await expect(receipt).toContainText("Massage oil × 2");
  await expect(receipt).toContainText("5-pack (prepaid package)");
  await expect(receipt).toContainText("For Jamie Rivera");

  // A gift certificate tile opens the gift details with the amount filled in.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "Quick sale" }).click();
  await page.getByRole("button", { name: "Sell a Gift certificate $75.00" }).click();
  await expect(page.getByLabel("Amount in dollars")).toHaveValue("75");
});
