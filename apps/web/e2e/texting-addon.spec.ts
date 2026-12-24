import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, uid } from "./helpers";

async function sql(text: string, values: unknown[]) {
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(text, values);
  await db.end();
}

/** No sideways scroll on a 320px phone or with text at 200%. */
async function fits(page: Page) {
  const size = page.viewportSize()!;
  for (const [width, font] of [[320, ""], [size.width, "200%"]] as const) {
    await page.setViewportSize({ width, height: size.height });
    await page.evaluate((f) => (document.documentElement.style.fontSize = f), font);
    const over = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(over, `${width}px ${font}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("texting add-on: price, asking, the admin's steps, the month's texts, and turning it off", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "changes the test database");
  test.setTimeout(120_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const id = me.businesses[0].id as string;
  // A name of its own: the admin's list has every test's business.
  const name = `Lakeside Texting ${uid()}`;
  const plan = (set: string) => sql(`UPDATE businesses SET ${set} WHERE id = $1`, [id]);

  await sql("UPDATE businesses SET name = $2, display_name = NULL WHERE id = $1", [id, name]);
  // A business on its free trial sees the price, and subscribes first.
  await plan("plan_status = 'none', trial_ends_at = now() + interval '20 days'");
  await page.goto("/more");
  await page.getByRole("link", { name: /^Texting/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Texting" })).toBeVisible();
  const cost = page.getByRole("region", { name: "What it costs" });
  await expect(cost).toContainText("$25.00 once");
  await expect(cost).toContainText("If they won't approve it, we refund it.");
  await expect(cost).toContainText("$15.00 a month with 500 texts");
  await expect(page.getByRole("link", { name: "subscribe to a plan" })).toHaveAttribute("href", "/plan");
  await expect(page.getByRole("button", { name: /Continue to pay/ })).toHaveCount(0);
  await expectAccessible(page, "texting before a plan");

  // On a plan: online booking first, then the application.
  await plan("plan_status = 'active', plan_term = 'monthly', plan_customer_id = 'cus_' || id, plan_subscription_id = 'sub_' || id");
  await page.reload();
  await expect(page.getByRole("link", { name: "turn on online booking" })).toBeVisible();
  await sql("UPDATE businesses SET booking_enabled = true, booking_slug = $2 WHERE id = $1", [id, `addon-${uid()}`.toLowerCase()]);
  await page.reload();
  const send = page.getByRole("button", { name: "Continue to pay $25.00" });
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Enter the business's legal name.");
  await page.getByLabel("Kind of business").selectOption("company");
  await expect(page.getByLabel("EIN")).toBeVisible();
  await page.getByLabel("Kind of business").selectOption("sole");
  await expect(page.getByLabel("EIN")).toHaveCount(0);
  await page.getByLabel("Legal name").fill("Riley Fakeowner");
  await page.getByLabel("Website").fill("https://wellness.example.com");
  await page.getByLabel("Street address").fill("1 Main St");
  await page.getByLabel("City").fill("Manhattan");
  await page.getByLabel("State", { exact: true }).selectOption("KS");
  await page.getByLabel("ZIP code").fill("66502");
  await page.getByLabel("Contact's first name").fill("Riley");
  await page.getByLabel("Contact's last name").fill("Fakeowner");
  await page.getByLabel("Contact's email").fill("riley@example.com");
  await page.getByLabel("Contact's phone").fill("(785) 555-0100");
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Choose what happens when the month's texts are used up.");
  await page.getByRole("radio", { name: /^Stop texting until next month/ }).check();
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Tick that you agree to the price.");
  await page.getByRole("checkbox", { name: /^I agree to \$25\.00 today and \$15\.00 a month/ }).check();
  await expectAccessible(page, "texting application");
  await fits(page);
  await send.click();
  // No Stripe account is connected in this test, so paying stops there; the application is kept.
  await expect(page.getByRole("alert")).toContainText("Paying for texting isn't set up yet.");
  await sql("UPDATE texting_addons SET status = 'requested', setup_paid_at = now(), requested_at = now() WHERE business_id = $1", [id]);
  await page.reload();
  await expect(page.getByRole("region", { name: "We're getting your application ready" })).toBeVisible();
  await expect(page.getByLabel("Legal name")).toHaveValue("Riley Fakeowner");
  await expect(page.getByRole("region", { name: "Cancel my request" })).toContainText("the $25.00 is refunded");
  await expectAccessible(page, "texting asked for");

  // The No SAS Business admin (a never-billed business's owner) asks for something.
  await plan("plan_status = 'comped'");
  await page.goto("/admin");
  const mine = page.getByRole("region", { name: "Texting for businesses" }).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(mine).toContainText("New: get a number and send the application");
  await mine.getByText(`Application for ${name}`).click();
  await expect(mine).toContainText("1 Main St, Manhattan, Kansas 66502");
  await mine.getByText(`Ask ${name} something, or say it was turned down`).click();
  await expectAccessible(page, "admin, texting request");
  await fits(page);
  await mine.getByLabel("What to tell them").fill("Which address is on your tax papers?");
  await mine.getByRole("button", { name: "Ask them" }).click();
  await expect(mine).toContainText("Waiting for the business's answer");

  await plan("plan_status = 'active'");
  await page.goto("/texting");
  await expect(page.getByRole("region", { name: "We need something from you" })).toContainText("Which address is on your tax papers?");
  await page.getByLabel("Street address").fill("2 Main St");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. We'll email you when your application goes in." })).toBeVisible();

  // Sent with its number, then approved.
  await plan("plan_status = 'comped'");
  await page.goto("/admin");
  await mine.getByLabel("Number's id from AWS").fill("833-555-0100");
  await mine.getByRole("button", { name: "Save number, application sent" }).click();
  await expect(page.getByRole("alert")).toContainText("Paste the number's id from AWS");
  await mine.getByLabel("Number's id from AWS").fill(`phone-${id.replace(/-/g, "")}`);
  await mine.getByRole("button", { name: "Save number, application sent" }).click();
  await expect(mine).toContainText("With the phone carriers");
  await mine.getByRole("button", { name: "Approved: turn texting on" }).click();
  await expect(mine).toContainText("Approved: texting is on");

  // On: the month's texts, and the choice for when they're used up.
  await plan("plan_status = 'active'");
  await page.goto("/texting");
  await expect(page.getByRole("region", { name: "Texting is on" })).toBeVisible();
  await expect(page.getByRole("region", { name: "This month" })).toContainText("0 of 500 texts sent.");
  await page.getByRole("radio", { name: /^Keep texting, for 3 cents a text/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expectAccessible(page, "texting on");
  await fits(page);
  await page.goto("/plan");
  await expect(page.getByRole("region", { name: "Your price" })).toContainText("Texting (500 texts a month)$15.00");

  // Off, after a second tap, and back on while the number is kept.
  await page.goto("/texting");
  await page.getByRole("button", { name: "Turn texting off" }).click();
  await page.getByRole("button", { name: "Yes, turn it off" }).click();
  await expect(page.getByRole("region", { name: "Texting is off" })).toBeVisible();
  await expectAccessible(page, "texting off");
  await page.getByRole("button", { name: "Turn texting back on" }).click();
  await expect(page.getByRole("region", { name: "Texting is on" })).toBeVisible();
});
