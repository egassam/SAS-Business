import { expect, test, type Locator, type Page } from "@playwright/test";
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

/** No sideways scrolling on the page, or (on the admin page, which has older problems of its own) in one part of it. */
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
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page, part);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page, part);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("practice business: the admin makes it, invites a tester as owner, payroll shows, and Reset starts over", async ({ page }) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(15_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  // This test's business stands in for the never-billed one.
  await sql("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [me.businesses[0].id]);

  await page.goto("/admin");
  const section = page.getByRole("region", { name: "Practice business" });
  await expect(section.getByText(/nothing leaves the app/)).toBeVisible();
  // One practice business per server, and the phone and desktop runs share a database: they take turns.
  const lock = new pg.Client({ connectionString: e2eDb() });
  await lock.connect();
  await lock.query("SELECT pg_advisory_lock(7155)");
  try {
    await sql("UPDATE businesses SET plan_status = 'none' WHERE plan_status = 'practice'");
    await page.reload();
    await section.getByRole("button", { name: "Make the practice business" }).click();
    await steps(page, section);
  } finally {
    await lock.query("SELECT pg_advisory_unlock(7155)").catch(() => {});
    await lock.end();
  }
});

async function steps(page: Page, section: Locator) {
  await expect(section.getByRole("status")).toContainText("The practice business is ready, filled with fake data.");
  await check(page, "admin practice business", "section[aria-labelledby=platform-practice]");

  await section.getByRole("button", { name: "Open the practice business" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  const banner = page.getByRole("region", { name: "Practice business" });
  await expect(banner).toContainText("nothing here is real, and nothing leaves the app");

  // A tester is invited as an owner; invitations can't be emailed from here.
  await page.getByRole("button", { name: "Tester (owner: everything)" }).click();
  await expect(page.getByText(/They become an owner of this practice business/)).toBeVisible();
  await page.getByLabel("Their email").fill(`tester${uid()}@example.com`);
  await expect(page.getByRole("button", { name: "Email the invitation" })).toHaveCount(0);
  await page.getByRole("button", { name: "Get an invitation link" }).click();
  await expect(page.getByLabel(/Link for tester/)).toHaveValue(/\/join#/);
  await check(page, "practice team tester invite");

  // Fake clients, payroll in More, no plan to pay.
  await page.goto("/clients");
  await expect(page.getByText("Avery Sample")).toBeVisible();
  await page.getByRole("link", { name: "More", exact: true }).click();
  await expect(page.getByRole("link", { name: /Payroll/ }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Your plan/ })).toHaveCount(0);

  // Screens where saving is refused say so up front.
  await page.goto("/email");
  await expect(banner).toContainText("On this screen: email settings can't be saved and test emails don't go.");
  await check(page, "practice email settings notice");
  await page.goto("/services");
  await expect(banner).toBeVisible();
  await expect(banner).not.toContainText("On this screen:");

  // Sample training appointments: already there in a new one, and put back when they've gone.
  await banner.getByRole("button", { name: "Add sample training appointments" }).click();
  await expect(banner.getByRole("status")).toHaveText("The training appointments are already there.");
  await sql("DELETE FROM appointments WHERE business_id = (SELECT id FROM businesses WHERE plan_status = 'practice' AND closed_at IS NULL)");
  await banner.getByRole("button", { name: "Add sample training appointments" }).click();
  await expect(banner.getByRole("status")).toHaveText("Training appointments added. Open the Schedule to see them.", { timeout: 15_000 });
  await check(page, "practice training appointments added");
  await page.goto("/schedule?view=day");
  await expect(page.getByRole("button", { name: /Blake Testwell/ })).toBeVisible();

  // View as client: from the box at the top, picking one, into their portal, and back.
  await banner.getByRole("button", { name: "View as client" }).click();
  await banner.getByLabel("Which client?").selectOption({ label: "Avery Sample" });
  await check(page, "practice view as client");
  await banner.getByRole("button", { name: "Their portal" }).click();
  const bar = page.getByRole("region", { name: "Viewing as a client" });
  await expect(bar).toContainText("Viewing as Avery Sample.");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByLabel("6-digit code")).toHaveCount(0);
  await expect(page.getByText(/Personal training, 60 minutes/).first()).toBeVisible();
  await check(page, "a fake client's portal");
  await bar.getByRole("button", { name: "Back to the app" }).click();
  await expect(page).toHaveURL(/\/schedule\?view=day/);
  await expect(bar).toHaveCount(0);

  // From an appointment, into their workouts.
  await page.getByRole("button", { name: /Blake Testwell/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /View as client ?: Blake Testwell/ }).click();
  await check(page, "a visit with view as client open");
  await page.getByRole("dialog").getByRole("button", { name: "Their workouts" }).click();
  await expect(bar).toContainText("Viewing as Blake Testwell.");
  await expect(page.getByRole("link", { name: "Form checks" }).or(page.getByRole("button", { name: "Sign out" })).first()).toBeVisible();
  await check(page, "a fake client's workouts");
  // The browser's own Back also ends it.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Schedule" })).toBeVisible();
  await expect(bar).toHaveCount(0);

  // From the client's page; a client with no trainer is told why.
  await page.goto("/clients");
  await page.getByRole("link", { name: /Finley Demo/ }).click();
  await page.getByRole("button", { name: /View as client ?: Finley Demo/ }).click();
  await page.getByRole("button", { name: "Their workouts" }).click();
  await expect(page.getByText(/This client can't use workouts yet/)).toBeVisible();
  await check(page, "client page with view as client");
  await page.goto("/schedule?view=day");

  // Reset, with a confirm step.
  await banner.getByRole("button", { name: "Reset to fresh fake data" }).click();
  await expect(banner.getByText(/Start over\? Everything in the practice business is erased/)).toBeVisible();
  await check(page, "practice reset confirm");
  await banner.getByRole("button", { name: "Keep it" }).click();
  await banner.getByRole("button", { name: "Reset to fresh fake data" }).click();
  const before = (await sql("SELECT id FROM businesses WHERE plan_status = 'practice' AND closed_at IS NULL")).rows[0].id as string;
  await banner.getByRole("button", { name: "Yes, start over" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Practice business" })).toBeVisible();
  expect((await sql("SELECT 1 FROM businesses WHERE id = $1", [before])).rowCount).toBe(0);
  await page.goto("/clients");
  await expect(page.getByText("Avery Sample")).toBeVisible();
}
