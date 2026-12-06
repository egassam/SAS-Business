import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

/** Someone changes the database behind the app's back: a made-up entry in this business's activity log. */
async function forgeEntry(businessId: string) {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres");
  url.pathname = "/sas_business_e2e";
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    const head = (await db.query("SELECT last_hash FROM audit_chain_heads WHERE chain_key = $1", [`b:${businessId}`])).rows[0].last_hash;
    await db.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'forged','success',$2,$3,$4)", [businessId, head, "f".repeat(64), `b:${businessId}`]);
  } finally {
    await db.end();
  }
}

test("activity log check: check now, then a changed entry is reported on the Activity log and the home screen", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Activity log/ }).click();
  const card = page.getByRole("region", { name: "Activity log check" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("once a day");
  await card.getByRole("button", { name: "Check now" }).click();
  await expect(card.getByRole("status")).toHaveText("Checked just now: every entry is as it was recorded.");
  await expectAccessible(page, "activity log check");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // After a reload, the last check is shown, and the log lists it.
  await page.reload();
  await expect(card).toContainText("Checks out");
  await expect(page.getByRole("cell", { name: "Activity log checked" }).first()).toBeVisible();

  // Someone changes the records directly: the next check says so, right away.
  await forgeEntry(businessId);
  await card.getByRole("button", { name: "Check now" }).click();
  await expect(card.getByRole("alert")).toContainText("changed or are missing");
  await expectAccessible(page, "activity log check, problem found");

  // The home screen warns, and leads back to the check.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Home/ }).first().click();
  const warning = page.getByRole("alert").filter({ hasText: "Action needed" });
  await expect(warning).toContainText("changed or are missing");
  await expectAccessible(page, "home with activity log warning");
  await warning.getByRole("link", { name: "See the activity log check" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Activity log" })).toBeVisible();
  await expect(card.getByRole("alert")).toContainText("Don't delete anything");
});
