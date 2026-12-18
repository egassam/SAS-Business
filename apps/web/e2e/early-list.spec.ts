import { expect, test } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// The website's early list in the app. The website is a stand-in (e2e/start-api.mjs) with fake people.
test.skip(!!process.env.E2E_BASE_URL, "Uses the stand-in website from the test server.");

test("the owner connects the website with a key and sees the early list", async ({ page, request }) => {
  await massagePractice(page);
  // Another business's owner doesn't see it; only No SAS Business's own (never-billed) business does.
  await page.goto("/more");
  await expect(page.getByRole("heading", { level: 2, name: "Your business" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Early list/ })).toHaveCount(0);
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [me.businesses[0].id]);
  await db.end();
  await page.goto("/more");
  await page.getByRole("link", { name: /Early list/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Early list" })).toBeVisible();
  await expectAccessible(page, "early list, not connected");

  await page.getByRole("button", { name: "Make a key" }).click();
  const key = await page.getByLabel("Your secret key").inputValue();
  expect(key.length).toBeGreaterThanOrEqual(40);
  await expectAccessible(page, "early list, key shown");

  // Not on the website yet: the problem is said plainly.
  await page.getByRole("button", { name: "Load the list" }).click();
  await expect(page.getByRole("alert")).toContainText("The website didn't accept the key");

  // Saved on the website: the list loads, newest first.
  await request.post("http://127.0.0.1:3198/__key", { data: key });
  await page.getByRole("button", { name: "Load the list" }).click();
  await expect(page.getByRole("heading", { name: "2 people on the list" })).toBeVisible();
  const people = page.getByRole("list", { name: "People on the early list" }).getByRole("listitem");
  await expect(people.first()).toContainText("Sam Lee");
  await expect(people.first()).toContainText("sam@example.com");
  await expect(people.first()).toContainText("Shop or retail");
  await expect(page.getByLabel("Your secret key")).toHaveCount(0); // never shown again

  await page.getByLabel("Search").fill("massage");
  await expect(page.getByRole("status").filter({ hasText: "shown" })).toHaveText("1 of 2 shown.");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download as a spreadsheet" }).click();
  expect((await download).suggestedFilename()).toMatch(/^early-list-\d{4}-\d{2}-\d{2}\.csv$/);
  await expectAccessible(page, "early list");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
