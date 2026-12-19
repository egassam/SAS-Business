import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// No SAS Business's own business, apart from the owner's practice (owner, 2026-12-18: "I need to get my two different businesses separated").
test.skip(!!process.env.E2E_BASE_URL, "changes the test database");

const e2eDb = () => Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString();
async function sql(query: string, params: unknown[] = []) {
  const db = new pg.Client({ connectionString: e2eDb() });
  await db.connect();
  const r = await db.query(query, params);
  await db.end();
  return r;
}

async function noHorizontalScroll(page: Page, part?: string) {
  const overflow = await page.evaluate((sel) => {
    if (sel) {
      const el = document.querySelector(sel)!;
      return el.scrollWidth - el.clientWidth;
    }
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  }, part);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
async function check(page: Page, name: string, part?: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectAccessible(page, `${name} ${scheme}`);
  }
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page, part);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page, part);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("No SAS Business's own business: made from the admin page; the admin items move there and leave the practice", async ({ page }) => {
  test.setTimeout(180_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const practice = me.businesses[0].id as string;
  // This test's business stands in for BCS Wellness, the never-billed practice.
  await sql("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [practice]);

  // Before: the admin page is in the practice's More menu, with the button to make the other business.
  await page.goto("/more");
  await expect(page.getByRole("link", { name: /^No SAS Business admin/ })).toBeVisible();
  // One per server, and the phone and desktop runs share a database: they take turns.
  const lock = new pg.Client({ connectionString: e2eDb() });
  await lock.connect();
  await lock.query("SELECT pg_advisory_lock(7156)");
  try {
    await sql("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE is_platform AND closed_at IS NULL");
    await page.getByRole("link", { name: /^No SAS Business admin/ }).click();
    const own = page.getByRole("region", { name: "No SAS Business’s own business" });
    await expect(own).toContainText("It starts empty");
    await check(page, "admin, own business card", "section[aria-labelledby=platform-own]");
    await own.getByRole("button", { name: "Make No SAS Business's own business" }).click();

    // Now in No SAS Business: the admin page in full, and its own menu.
    await expect(page.getByRole("heading", { level: 1, name: "No SAS Business admin" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Prices" })).toBeVisible();
    await expect(page.getByRole("region", { name: "No SAS Business’s own business" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: /Businesses \(\d+\)/ })).toContainText("No SAS Business (No SAS Business's own)");
    await page.getByRole("link", { name: "More", exact: true }).click();
    await expect(page.getByRole("link", { name: /^No SAS Business admin/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Software subscriptions/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Early list/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Accounting/ }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /^Your plan/ })).toHaveCount(0);
    await check(page, "no sas business more menu");

    // Back to the practice with the business list at the top: the No SAS Business items are gone from it.
    await page.getByRole("button", { name: /switch business/ }).click();
    await page.getByRole("button", { name: "Healing Hands Massage" }).click();
    await page.goto("/more");
    await expect(page.getByRole("heading", { level: 2, name: "Your business" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^No SAS Business admin/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Early list/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Software subscriptions/ })).toHaveCount(0);
    // The admin page by its address points to No SAS Business instead.
    await page.goto("/admin");
    const card = page.getByRole("region", { name: "No SAS Business’s own business" });
    await expect(card.getByRole("button", { name: "Open No SAS Business" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Prices" })).toHaveCount(0);
    await check(page, "admin from the practice");
    await card.getByRole("button", { name: "Open No SAS Business" }).click();
    await expect(page.getByRole("region", { name: "Prices" })).toBeVisible();
  } finally {
    await sql("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE is_platform AND closed_at IS NULL").catch(() => {});
    await lock.query("SELECT pg_advisory_unlock(7156)").catch(() => {});
    await lock.end();
  }
});
