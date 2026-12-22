import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres");
  url.pathname = "/sas_business_e2e";
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/**
 * The link in a "a time opened up" email. Emails in these tests go to a local address clients couldn't open,
 * so the offer is made here the same way the server makes it (a random token; only its SHA-256 is stored).
 */
async function offerLink(slug: string, date: string, minute: number): Promise<string> {
  return withDb(async (db) => {
    const e = (
      await db.query(
        `SELECT w.id, w.business_id, m.user_id FROM waitlist_entries w JOIN businesses b ON b.id = w.business_id
           JOIN memberships m ON m.business_id = b.id AND m.role = 'owner' WHERE b.booking_slug = $1 AND w.status = 'waiting' ORDER BY w.created_at DESC LIMIT 1`,
        [slug],
      )
    ).rows[0];
    const token = randomBytes(32).toString("base64url");
    await db.query(
      "INSERT INTO waitlist_offers (business_id, entry_id, staff_user_id, visit_date, start_minute, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + interval '2 days')",
      [e.business_id, e.id, e.user_id, date, minute, createHash("sha256").update(token).digest("hex")],
    );
    return `/waitlist#${token}`;
  });
}

async function openBooking(page: Page, slug: string) {
  const more = () => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await more();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();
  await more();
  await page.getByRole("link", { name: /^Online booking/ }).click();
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByLabel("Minimum notice in hours").fill("0");
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();
}

async function fitsNarrow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 6)
      .map((el) => `${el.tagName}.${el.className} ${Math.round(el.getBoundingClientRect().right)}`),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), wide.join(" | ")).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("waitlist: the owner turns it on, a client joins from the booking page, then books an opening from the email link", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const slug = `wait-${info.project.name}-${uid()}`;
  await openBooking(page, slug);

  // The owner turns the waitlist on and chooses how late openings are offered.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Waitlist/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Waitlist" })).toBeVisible();
  await page.getByRole("checkbox", { name: /Use a waitlist/ }).check();
  await expect(page.getByRole("status").filter({ hasText: "Waitlist on." })).toBeVisible();
  await page.getByLabel("Offer openings up to").selectOption("4");
  await expect(page.getByRole("status").filter({ hasText: "up to 4 hours before" })).toBeVisible();
  await expect(page.getByText("Nobody is waiting.")).toBeVisible();
  await expectAccessible(page, "waitlist settings");

  // A client joins from the booking page.
  const ctx = await browser.newContext({ ...info.project.use });
  const client = await ctx.newPage();
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const day = plusDays(today, 2);
  await client.getByLabel("Or pick another date").fill(day);
  await expect(client.getByRole("radio", { name: "9:00 AM", exact: true })).toBeVisible();
  await client.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(client.getByRole("heading", { name: "Join the waitlist" })).toBeFocused();
  await client.getByRole("checkbox", { name: /Morning/ }).check();
  await client.getByLabel("Your name").fill("Wren Waiting");
  await client.getByLabel("Email").fill("wren@example.com");
  await client.getByLabel("Phone").fill("555-010-4444");
  await expectAccessible(client, "join the waitlist");
  await fitsNarrow(client);
  await client.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(client.getByRole("heading", { name: "You're on the waitlist" })).toBeFocused();
  await expectAccessible(client, "on the waitlist");

  // The owner sees them.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Waiting (1)" })).toBeVisible();
  await expect(page.getByText("Wren Waiting", { exact: true })).toBeVisible();
  await expect(page.getByText(/Mornings · with|Mornings · anyone/)).toBeVisible();
  await expectAccessible(page, "waitlist list");
  await fitsNarrow(page);

  // A time opens up: the client books it from the email link.
  await client.goto(await offerLink(slug, day, 615));
  await expect(client.getByRole("heading", { level: 1, name: /A time opened up at/ })).toBeVisible();
  await expect(client.getByRole("button", { name: "Book 10:15 AM" })).toBeDisabled();
  await expectAccessible(client, "waitlist offer");
  await fitsNarrow(client);
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: "Book 10:15 AM" }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  // Add to calendar, as after booking online.
  await expect(client.getByRole("link", { name: "Apple or Outlook calendar" })).toHaveAttribute("download", "appointment.ics");
  await expect(client.getByRole("link", { name: "Google Calendar (opens Google)" })).toHaveAttribute("href", /^https:\/\/calendar\.google\.com\/.*dates=\d{8}T\d{2}1500Z/);
  await expectAccessible(client, "waitlist booked");
  await fitsNarrow(client);
  await ctx.close();

  // They're off the list, and on the schedule.
  await page.reload();
  await expect(page.getByText("Nobody is waiting.")).toBeVisible();
});

test("last-minute openings: tomorrow's open times become a social post", async ({ page }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await openBooking(page, `open-${info.project.name}-${uid()}`);
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Last-minute openings/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Last-minute openings" })).toBeVisible();
  await page.getByRole("button", { name: "Tomorrow" }).click();
  await expect(page.getByRole("button", { name: "Tomorrow" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: /Open times tomorrow/ })).toBeVisible();
  await expect(page.getByText(/60-minute massage: 9:00 AM/)).toBeVisible();
  await expectAccessible(page, "openings");
  await fitsNarrow(page);
  await page.getByRole("button", { name: "Make a social post" }).click();
  await expect(page).toHaveURL(/\/marketing\/designs\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Now booking" })).toBeVisible();

  // The email: a campaign draft to look over before sending.
  await page.goto("/openings");
  await page.getByRole("button", { name: "Tomorrow" }).click();
  await expect(page.getByText(/60-minute massage: 9:00 AM/)).toBeVisible();
  await page.getByRole("button", { name: "Email your clients" }).click();
  await expect(page).toHaveURL(/\/marketing\/campaigns\/[0-9a-f-]{36}$/);
});
