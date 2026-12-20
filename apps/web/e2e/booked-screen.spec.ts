import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

/** "You're booked!" with Add to calendar (owner, 2026-12-20). Fake data only. */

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

async function fillAndBook(client: Page, date: string, time: string, who: { name: string; email: string; phone: string }) {
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByLabel("Or pick another date").fill(date);
  await client.getByRole("radio", { name: time, exact: true }).check();
  await client.getByLabel("Your name").fill(who.name);
  await client.getByLabel("Email").fill(who.email);
  await client.getByLabel("Phone").fill(who.phone);
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: new RegExp(`^Book 60-minute massage on .+ at ${time}`) }).click();
}

test("a client sees they're booked, can add it to a calendar, get directions and forms, and book again; a refused booking says so", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const ownerId = me.user.id as string;
  const base = `/api/businesses/${businessId}`;
  const send = async (method: "post" | "put", url: string, data: object) => {
    const r = await page.request[method](`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const services = (await (await page.request.get(`${base}/services`)).json()).services as Array<{ id: string; name: string }>;
  const svc = services.find((s) => s.name === "60-minute massage")!.id;
  const slug = `booked-${info.project.name}-${Date.now() % 1_000_000}`;
  await send("put", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  await send("put", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 15, bookableServiceIds: [svc] });
  await send("put", "/page", { enabled: true, slug: `${slug}-page`, tagline: "", about: "", address: "12 Elm St, Springfield, IL", phone: "(555) 010-0000", email: "", website: "", instagram: "", facebook: "", tiktok: "", reviewUrl: "", hoursText: "", showPrices: true, serviceIds: [] });
  // The forms link needs an address a phone can open; localhost never counts, so the test sets it.
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  if (!process.env.E2E_BASE_URL) {
    await db.connect();
    await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [businessId, new URL(page.url()).origin]);
    await db.end();
  }

  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.goto(`/book/${slug}`);
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await fillAndBook(client, plusDays(today, 3), "10:15 AM", { name: "Riley Booker", email: "riley@example.com", phone: "555-010-7777" });

  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await expect(client.getByText(/^60-minute massage with Casey on .+ at 10:15 AM\.$/)).toBeVisible();
  const calendar = client.getByRole("group", { name: "Add it to your calendar" });
  const file = calendar.getByRole("link", { name: "Apple or Outlook calendar" });
  await expect(file).toHaveAttribute("download", "appointment.ics");
  // The file made on the phone names the service; it comes from the browser, not a server.
  const [download] = await Promise.all([client.waitForEvent("download"), file.click()]);
  const ics = await (await download.createReadStream())!.toArray().then((c) => Buffer.concat(c).toString("utf8"));
  expect(ics).toContain("SUMMARY:60-minute massage with Casey at Healing Hands Massage");
  expect(ics).toContain("LOCATION:12 Elm St\\, Springfield\\, IL");
  // Google's link never carries the service.
  const google = new URL((await calendar.getByRole("link", { name: /Google Calendar/ }).getAttribute("href"))!);
  expect(google.host).toBe("calendar.google.com");
  expect(google.searchParams.get("text")).toBe("Appointment with Casey at Healing Hands Massage");
  await expect(client.getByText("12 Elm St, Springfield, IL")).toBeVisible();
  await expect(client.getByRole("link", { name: /^Directions/ })).toHaveAttribute("href", /12%20Elm|12\+Elm/);
  if (!process.env.E2E_BASE_URL) await expect(client.getByRole("link", { name: "Fill out your forms" })).toHaveAttribute("href", /\/intake#/);
  await expectAccessible(client, "you're booked");
  await narrowAndLarge(client);

  // Book another visit starts over, with the person's details kept.
  await client.getByRole("button", { name: "Book another visit" }).click();
  await expect(client.getByRole("heading", { level: 1, name: "Book with Healing Hands Massage" })).toBeVisible();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toHaveCount(0);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByLabel("Or pick another date").fill(plusDays(today, 5));
  await client.getByRole("radio", { name: "9:00 AM", exact: true }).check();
  await expect(client.getByLabel("Your name")).toHaveValue("Riley Booker");
  await expect(client.getByRole("checkbox", { name: "I agree to the cancellation policy." })).not.toBeChecked();

  // A client who owes a late-cancel fee: someone typing their phone sees it couldn't be booked, not why.
  await send("put", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", lateCancelFeeCents: 2500 });
  const owes = (await send("post", "/clients", { name: "Jamie Rivera", email: "jamie@example.com", phone: "(555) 010-1234" })).id as string;
  const visitDay = plusDays(today, 2);
  const appt = (await send("post", "/appointments", { staffUserId: ownerId, clientId: owes, date: visitDay, startMinute: 900, durationMinutes: 60, recurrence: null })).id as string;
  await send("post", `/appointments/${appt}/cancel`, { date: visitDay, late: true });
  await client.goto(`/book/${slug}`);
  await fillAndBook(client, plusDays(today, 4), "9:00 AM", { name: "Jamie Rivera", email: "someone@example.com", phone: "(555) 010-1234" });
  await expect(client.getByRole("heading", { name: "We couldn't book this online" })).toBeFocused();
  await expect(client.getByText("Nothing was booked. If we have your email on file, we've sent the details there.")).toBeVisible();
  await expect(client.getByText(/fee|charge|\$25/i)).toHaveCount(0);
  await expectAccessible(client, "couldn't book online");
  await narrowAndLarge(client);
  await context.close();
});
