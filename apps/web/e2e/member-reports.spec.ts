import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// Fake data only: three members, some check-ins and one class.

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fitsNarrow(page: Page) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(before);
}

test("member reports: members and dues, busy hours, classes and members to check on, each as a spreadsheet", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const ids = await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    const b = me.businesses[0].id;
    const call = (method: string, url: string, body?: object) =>
      fetch(`/api/businesses/${b}${url}`, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) => r.json());
    const plan = await call("POST", "/membership-plans", {
      name: "Unlimited", access: "unlimited", period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
      discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, online: false, classes: "free",
    });
    const accounts: string[] = [];
    for (const name of ["Jamie Rivera", "Morgan Lee", "Taylor Brooks"]) {
      const client = await call("POST", "/clients", { name });
      accounts.push((await call("POST", "/memberships", { planId: plan.id, clientId: client.id, agreed: true, signedName: name })).id);
    }
    return { business: b as string, user: me.user.id as string, accounts };
  });
  // Through the database: Morgan and Taylor joined 40 days ago and are paid up; Jamie and Morgan came in recently.
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  const ago = (n: number) => `(SELECT (now() AT TIME ZONE timezone)::date - ${n} FROM businesses WHERE id = $1)`;
  await db.query(`UPDATE member_accounts SET start_date = ${ago(40)} WHERE business_id = $1 AND id = ANY($2)`, [ids.business, ids.accounts.slice(1)]);
  await db.query("UPDATE membership_members SET added_at = now() - interval '40 days' WHERE account_id = ANY($1)", [ids.accounts.slice(1)]);
  await db.query("UPDATE membership_charges SET status = 'paid', closed_at = now() WHERE account_id = ANY($1)", [ids.accounts]);
  for (const [i, back] of [[0, 1], [0, 2], [1, 3]] as const) {
    await db.query(
      `INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, created_at)
       SELECT a.business_id, a.id, mm.id, mm.client_id, ${ago(back)}, now() - interval '${back} days' FROM member_accounts a JOIN membership_members mm ON mm.account_id = a.id WHERE a.id = $2`,
      [ids.business, ids.accounts[i]],
    );
  }
  await db.query(
    `INSERT INTO gym_classes (business_id, name, description, instructor_user_id, weekdays, start_minute, duration_minutes, capacity, dropin_cents, starts_on, created_by)
     VALUES ($1, 'Spin', '', $2, '{0,1,2,3,4,5,6}', 360, 45, 10, 0, ${ago(5)}::text, $2)`,
    [ids.business, ids.user],
  );
  await db.end();

  await page.goto("/memberships");
  await page.getByRole("link", { name: "Member reports" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Member reports" })).toBeVisible();
  const members = page.getByRole("region", { name: "Members and dues" });
  await expect(members.getByRole("list", { name: "Memberships now" })).toContainText("Active");
  await expect(members.getByRole("table", { name: /By month/ })).toBeVisible();
  const busy = page.getByRole("region", { name: "Busy hours" });
  await expect(busy).toContainText("3 check-ins");
  await expect(busy.getByRole("table", { name: "Check-ins by hour and day" })).toBeVisible();
  const classes = page.getByRole("region", { name: "Classes", exact: true });
  await expect(classes.getByRole("table", { name: "By class" })).toContainText("Spin");
  const risk = page.getByRole("region", { name: "Members to check on" });
  await expect(risk.getByRole("table")).toContainText("Taylor Brooks");
  await expect(risk.getByRole("table")).not.toContainText("Jamie Rivera");
  await expectAccessible(page, "member reports");
  await fitsNarrow(page);

  // A spreadsheet download.
  const [file] = await Promise.all([page.waitForEvent("download"), risk.getByRole("button", { name: /Download spreadsheet/ }).click()]);
  expect(file.suggestedFilename()).toMatch(/^members-to-check-on-.*\.csv$/);
  const csv = readFileSync((await file.path())!, "utf8");
  expect(csv).toContain("Member,Plan,Last visit,Days away,Past due");
  expect(csv).toContain("Taylor Brooks,Unlimited,Never,40,No");

  // A longer wait: Morgan (in 3 days ago) stays off; the owner makes 30 days the usual.
  await risk.getByLabel("Haven't come in for").selectOption("30");
  await expect(risk.getByRole("table")).toContainText("Taylor Brooks");
  await expect(risk.getByRole("table")).not.toContainText("Morgan Lee");
  await risk.getByRole("button", { name: "Make this the usual" }).click();
  await expect(risk.getByRole("status")).toContainText("30 days is now the usual setting.");
  await page.getByLabel("Busy hours and classes for").selectOption("30");
  await expect(busy).toContainText("3 check-ins");
  await expectAccessible(page, "member reports, 30 days");
});
