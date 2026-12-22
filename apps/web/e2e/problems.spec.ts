import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, uid } from "./helpers";

const e2eDb = () => Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString();
async function sql(query: string, params: unknown[] = []) {
  const db = new pg.Client({ connectionString: e2eDb() });
  await db.connect();
  const r = await db.query(query, params);
  await db.end();
  return r;
}

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(overflow, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("report a problem from Help; the No SAS Business admin answers it and it shows in the app", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const words = `The Save button does nothing (${test.info().project.name} ${uid()})`;
  await page.goto("/services");
  await page.getByRole("button", { name: "Help" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Report a problem" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Report a problem" })).toBeVisible();
  await expect(page.getByText(/^Screen:/)).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("What went wrong?")).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("What went wrong?").fill(words);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent. Thank you." })).toBeVisible();
  const mine = page.getByRole("region", { name: "What you’ve reported" });
  await expect(mine.getByRole("listitem")).toContainText(words);
  await check(page, "report a problem");

  // Only the admin has the list.
  // (The very first business in an empty database is never billed, and so the admin; this one may be it.)
  await sql("UPDATE businesses SET plan_status = 'none' WHERE id = $1", [me.businesses[0].id]);
  await page.goto("/problem-reports");
  await expect(page.getByText("This page is for the owner of No SAS Business.")).toBeVisible();
  await sql("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [me.businesses[0].id]);
  await page.goto("/more");
  await page.getByRole("link", { name: /^Problem reports/ }).click();
  const report = page.getByRole("form", { name: /^Report from/ }).filter({ hasText: words });
  await report.getByLabel("Your answer (optional)").fill("Fixed today, thank you.");
  await check(page, "problem reports");
  await report.getByRole("button", { name: "Mark as done" }).click();
  await expect(page.getByRole("region", { name: "Done", exact: true }).getByText(words)).toBeVisible();
  await page.goto("/report-problem");
  await expect(mine).toContainText("Answer: Fixed today, thank you.");
});

test("a notice says when emails aren't going out, and goes away when they are", async ({ page }) => {
  await massagePractice(page);
  const id = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  await sql("UPDATE businesses SET smtp_host = '127.0.0.1' WHERE id = $1", [id]);
  await sql("INSERT INTO service_failures (service, business_id, fails) VALUES ('email', $1, 3)", [id]);
  await page.goto("/services");
  const notice = page.locator(".alert").filter({ hasText: "Emails to your clients aren’t going out" });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link", { name: "Check your email settings" })).toBeVisible();
  await check(page, "service notice");
  await sql("DELETE FROM service_failures WHERE business_id = $1", [id]);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("after an import, the email that tells clients you've moved is one tap away", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/import");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "clients.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Email,Phone\nFake Person,fake.person@example.com,555-010-0000\n") });
  await page.getByRole("button", { name: "Import this file" }).click();
  const card = page.getByRole("region", { name: "Tell your clients you’ve moved" });
  await expect(card).toBeVisible();
  await check(page, "import, tell your clients");
  await card.getByRole("link", { name: "Look at the email" }).click();
  await expect(page.getByLabel(/^Subject/)).toHaveValue(/we've moved our booking$/);
  await check(page, "we've moved email");
});
