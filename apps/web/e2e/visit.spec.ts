import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

/**
 * The private link from a client's email. Emails in these tests go to a local
 * address clients couldn't open, so the link is made here the same way the
 * server makes it (a random token; only its SHA-256 is stored).
 */
async function linkFor(slug: string, date: string): Promise<string> {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres");
  url.pathname = "/sas_business_e2e";
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    const a = (
      await db.query(
        `SELECT a.id, a.business_id FROM appointments a JOIN businesses b ON b.id = a.business_id
          WHERE b.booking_slug = $1 AND a.start_date = $2 AND a.cancelled_at IS NULL ORDER BY a.created_at DESC LIMIT 1`,
        [slug, date],
      )
    ).rows[0];
    const token = randomBytes(32).toString("base64url");
    await db.query("INSERT INTO visit_links (business_id, appointment_id, visit_date, token_hash, expires_at) VALUES ($1,$2,$3,$4, now() + interval '10 days')", [
      a.business_id, a.id, date, createHash("sha256").update(token).digest("hex"),
    ]);
    return `/visit#${token}`;
  } finally {
    await db.end();
  }
}

async function openBooking(page: Page, slug: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Online booking/ }).click();
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByLabel("Minimum notice in hours").fill("0");
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();
}

test("a client changes, then cancels, their visit from the email link", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test database");
  test.setTimeout(120_000);
  await massagePractice(page);
  const slug = `visit-${info.project.name}-${uid()}`;
  await openBooking(page, slug);

  const clientContext = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await clientContext.newPage();
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const day = plusDays(today, 3);
  await client.getByLabel("Or pick another date").fill(day);
  await client.getByRole("radio", { name: "10:15 AM", exact: true }).check();
  await client.getByLabel("Your name").fill("Riley Booker");
  await client.getByLabel("Email").fill("riley@example.com");
  await client.getByLabel("Phone").fill("555-010-7777");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: /^Book 60-minute massage on .+ at 10:15 AM/ }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();

  // Change the time.
  await client.goto(await linkFor(slug, day));
  await expect(client.getByRole("heading", { level: 1, name: "Your appointment with Healing Hands Massage" })).toBeVisible();
  await expect(client.getByRole("heading", { level: 2, name: /at 10:15 AM$/ })).toBeVisible();
  await expect(client.getByText("60 minutes with Casey.")).toBeVisible();
  await expect(client.getByText(/Riley|60-minute/)).toHaveCount(0); // general wording only: no client name or service
  await expect(client.getByRole("region", { name: "Cancellation policy" })).toContainText("Please give more than 24 hours' notice");
  await expectAccessible(client, "visit link");
  await client.getByRole("button", { name: "Change the time" }).click();
  await expect(client.getByRole("heading", { name: "Choose a new time" })).toBeFocused();
  await expect(client.getByRole("radio", { name: "10:15 AM", exact: true })).toHaveCount(0); // its current time is not offered
  await client.getByRole("radio", { name: "2:00 PM", exact: true }).check();
  await expectAccessible(client, "visit link, choosing a new time");
  await client.getByRole("button", { name: /^Move to .* at 2:00 PM$/ }).click();
  await expect(client.getByRole("heading", { name: "Your appointment is changed" })).toBeFocused();
  await expect(client.getByText(/is now on .* at 2:00 PM/)).toBeVisible();
  expect(new URL(client.url()).hash).toBe(""); // the used link is out of the address bar
  await expectAccessible(client, "visit changed");

  // It's on the owner's schedule at the new time.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByLabel("Go to date").fill(day);
  await expect(page.getByRole("button", { name: /2:00 PM – 3:00 PM\s*Riley Booker/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /10:15 AM – 11:15 AM\s*Riley Booker/ })).toHaveCount(0);

  // Cancel, from the link in the "changed" email.
  await client.goto(await linkFor(slug, day));
  await client.getByRole("button", { name: "Cancel this appointment" }).click();
  const confirm = client.getByRole("heading", { name: /^Cancel your appointment on .* at 2:00 PM\?$/ });
  await expect(confirm).toBeFocused();
  await expect(client.getByRole("button", { name: "Yes, cancel it" })).toBeInViewport();
  await expectAccessible(client, "visit link, cancel");
  await client.getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(client.getByRole("heading", { name: "Your appointment is cancelled" })).toBeFocused();
  await clientContext.close();

  await page.reload();
  await page.getByLabel("Go to date").fill(day);
  await expect(page.getByRole("button", { name: /Riley Booker/ })).toHaveCount(0);
});
