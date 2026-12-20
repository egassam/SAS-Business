import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

/** Never lose a sale in progress (owner, 2026-12-20). Fake data only. */

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function narrowAndLarge(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("a sale in progress survives a refresh and a lost connection, is picked up, finished, or thrown away", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id}`;
  const post = async (url: string, data: object) => {
    const r = await page.request.post(`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  await post("/products", { name: "Massage oil", priceCents: 1500, taxable: false });
  await post("/products", { name: "Foam roller", priceCents: 3000, taxable: false });
  await post("/clients", { name: "Jamie Rivera" });

  // Quick sale: tap, and it's saved as it goes.
  await page.goto("/quick-sale");
  await page.getByRole("button", { name: /^Add Massage oil \$15\.00/ }).click();
  await page.getByLabel(/^Client/).selectOption({ label: "Jamie Rivera" });
  await expect(page.getByText("Saved as you go.")).toBeVisible();

  // The page is refreshed: the sale is in the list, and comes back.
  await page.reload();
  const list = page.getByRole("region", { name: "Sales in progress" });
  await expect(list).toContainText("Jamie Rivera · $15.00");
  await expect(list).toContainText("Quick sale, started by");
  await expectAccessible(page, "quick sale with sales in progress");
  await narrowAndLarge(page);
  await list.getByRole("link", { name: "Pick up the sale for Jamie Rivera, $15.00" }).click();
  await expect(page.getByRole("button", { name: "Charge $15.00" })).toBeVisible();
  await expect(page.getByLabel(/^Client/)).toHaveValue(/.+/);

  // Charge: checkout carries on with the same sale; add a tip.
  await page.getByRole("button", { name: "Charge $15.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await expect(page.getByText("Saved as you go.")).toBeVisible();
  await page.getByLabel("Tip in dollars (optional)").fill("5");
  await expect(page.getByRole("button", { name: "Complete sale · $20.00" })).toBeVisible();

  // The connection drops: it says so, and saves once it's back.
  await page.context().setOffline(true);
  await page.getByLabel("Tip in dollars (optional)").fill("6");
  await expect(page.getByRole("alert").filter({ hasText: "Not saved: no connection" })).toBeVisible({ timeout: 10_000 });
  await expectAccessible(page, "checkout, not saved");
  await page.context().setOffline(false);
  await expect(page.getByRole("alert").filter({ hasText: "Not saved: no connection" })).toHaveCount(0, { timeout: 15_000 });

  // A refresh on checkout keeps what was typed.
  await page.reload();
  await expect(page.getByLabel("Tip in dollars (optional)")).toHaveValue("6");

  // The Sales page lists it once (not twice); picked up, the tip is there.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  const again = page.getByRole("region", { name: "Sales in progress" });
  await expect(again.getByRole("listitem")).toHaveCount(1);
  await expect(again).toContainText("Jamie Rivera · $21.00");
  await expect(again).toContainText("Checkout, started by");
  await again.getByRole("link", { name: /^Pick up/ }).click();
  await expect(page.getByLabel("Tip in dollars (optional)")).toHaveValue("6");
  await expect(page.getByLabel("Price for Massage oil")).toHaveValue("15.00");
  await expectAccessible(page, "checkout picked up");
  await narrowAndLarge(page);
  await page.getByRole("button", { name: "Complete sale · $21.00" }).click();
  await expect(page.getByRole("article")).toContainText("Massage oil");

  // Finished: no longer in progress.
  await page.goto("/sales");
  await expect(page.getByRole("heading", { level: 1, name: "Sales" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Sales in progress" })).toHaveCount(0);

  // Another one, thrown away from the list.
  await page.goto("/quick-sale");
  await page.getByRole("button", { name: /^Add Foam roller \$30\.00/ }).click();
  await expect(page.getByText("Saved as you go.")).toBeVisible();
  await page.goto("/sales");
  const onSales = page.getByRole("region", { name: "Sales in progress" });
  await expect(onSales).toContainText("No client · $30.00");
  await onSales.getByRole("button", { name: "Throw away the sale for No client, $30.00" }).click();
  await expectAccessible(page, "sales, throw away a sale in progress");
  await narrowAndLarge(page);
  await onSales.getByRole("button", { name: "Yes, throw it away" }).click();
  await expect(onSales.getByRole("status")).toContainText("Threw away the sale for No client, $30.00.");
  await expect(onSales.getByRole("listitem")).toHaveCount(0);
});
