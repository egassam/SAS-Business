import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";
import { expectAccessible, mailTo, massagePractice, plusDays, uid } from "./helpers";

/** Booking from the client portal fills in the client's details and stays on their record (owner, 2026-12-23). Fake data only. */

const H = { "x-sas-request": "1" };
const everyDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 }));

async function sql(text: string, params: unknown[]) {
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  try {
    return (await db.query(text, params)).rows;
  } finally {
    await db.end();
  }
}

/** A business taking bookings, with the portal, email and waitlist on. */
async function business(page: Page, info: TestInfo) {
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id as string}`;
  const slug = `pb-${info.project.name}-${uid()}`;
  const put = async (url: string, data: object) => {
    const r = await page.request.put(`${base}${url}`, { headers: H, data });
    expect(r.ok(), await r.text()).toBeTruthy();
  };
  await put(`/staff/${me.user.id}/hours`, { hours: everyDay });
  await put("/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
  await put("/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "owner@example.com", password: "test-password", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  await put("/waitlist/settings", { enabled: true, cutoffHours: 2 });
  const addClient = async (data: object) => {
    const r = await page.request.post(`${base}/clients`, { headers: H, data });
    expect(r.ok(), await r.text()).toBeTruthy();
  };
  const clients = async () => (await (await page.request.get(`${base}/clients`)).json()).clients as Array<{ name: string; phone: string }>;
  return { businessId: me.businesses[0].id as string, slug, put, addClient, clients };
}

/** The client signs in to the portal on their own phone and taps Book an appointment. */
async function fromPortal(browser: Browser, info: TestInfo, slug: string, email: string) {
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  client.setDefaultTimeout(15_000);
  await client.goto(`/portal/${slug}`);
  await client.getByLabel("Email").fill(email);
  const codes = () => mailTo(email).map((m) => /^Subject: (\d{6}) is your sign-in code/m.exec(m)?.[1]).filter(Boolean);
  const before = codes().length;
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect.poll(() => codes().length, { timeout: 10_000 }).toBeGreaterThan(before);
  await client.getByLabel("6-digit code").fill(codes().at(-1)!);
  await client.getByRole("button", { name: "Sign in" }).click();
  await client.getByRole("link", { name: "Book an appointment" }).click();
  // Nothing about the client is in the address.
  await expect(client).toHaveURL(new RegExp(`/book/${slug}$`));
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  return { client, context, day: plusDays(today, 3) };
}

async function fitsNarrow(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.1)
      .slice(0, 6)
      .map((el) => `${el.tagName}.${el.className} "${(el.textContent ?? "").slice(0, 30)}" ${el.getBoundingClientRect().right}`),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), wide.join(" | ")).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("booking from the portal fills in the details, asks before a new provider sees the record, and emails the client", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(180_000);
  const b = await business(page, info);
  const email = `jamie.pb.${uid()}@example.com`;
  await b.addClient({ name: "Jamie Rivera", phone: "555-010-0101", email });
  // Dana works here too, and can't see Jamie's record.
  const danaContext = await browser.newContext({ ...info.project.use });
  const dana = await danaContext.newPage();
  await massagePractice(dana, "Dana Second");
  const danaId = (await (await dana.request.get("/api/auth/me")).json()).user.id as string;
  await danaContext.close();
  await sql("INSERT INTO memberships (business_id, user_id, role, specialty) SELECT $1, $2, 'staff', specialty FROM memberships WHERE business_id = $1 AND role = 'owner'", [b.businessId, danaId]);
  await b.put(`/staff/${danaId}/hours`, { hours: everyDay });

  const { client, context, day } = await fromPortal(browser, info, b.slug, email);
  await client.getByRole("radio", { name: "Dana", exact: true }).check();
  await client.getByLabel("Or pick another date").fill(day);
  await client.getByRole("radio", { name: "10:00 AM", exact: true }).check();
  await expect(client.getByLabel("Your name")).toHaveValue("Jamie Rivera");
  await expect(client.getByLabel("Email")).toHaveValue(email);
  await expect(client.getByLabel("Phone", { exact: true })).toHaveValue("555-010-0101");
  await expect(client.getByText("Filled in from your client portal.")).toBeVisible();
  await expect(client.getByRole("link", { name: "Back to your client portal" })).toBeVisible();

  // A new phone number can be saved to their record.
  await client.getByLabel("Phone", { exact: true }).fill("555-010-0202");
  await expect(client.getByRole("checkbox", { name: /Save this as my phone number/ })).toBeChecked();
  await expectAccessible(client, "booking filled in from the portal");
  await fitsNarrow(client);
  if (process.env.SCREENSHOT_DIR) await client.getByText("Filled in from your client portal.").locator("xpath=ancestor::fieldset").screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-portal-booking.png` });

  // Dana can't see Jamie's record: nothing is booked until Jamie agrees.
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  const bookIt = client.getByRole("button", { name: /^Book 60-minute massage on .+ at 10:00 AM/ });
  await bookIt.click();
  await expect(client.getByText(/Not booked yet\. Dana can't see your client record/)).toBeVisible();
  await expect(bookIt).toBeDisabled();
  await expectAccessible(client, "booking asks to share the record");
  await fitsNarrow(client);
  if (process.env.SCREENSHOT_DIR) await client.getByText(/Not booked yet/).locator("xpath=ancestor::fieldset").screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-portal-booking-share.png` });
  await client.getByRole("checkbox", { name: "Dana may see my client record." }).check();
  await bookIt.click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await expect.poll(() => mailTo(email).filter((m) => m.includes("Your appointment is booked for")).length).toBe(1);

  // On their own record: the portal shows it, and there's still one client, with the new number.
  await client.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(client.getByRole("region", { name: "Upcoming appointments" })).toContainText("with Dana");
  expect(await b.clients()).toEqual([expect.objectContaining({ name: "Jamie Rivera", phone: "555-010-0202" })]);
  await context.close();
});

test("a family sharing one email picks who it's for, on the booking page and the waitlist; Not me empties the form", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  const b = await business(page, info);
  const email = `rivera.pb.${uid()}@example.com`;
  await b.addClient({ name: "Jamie Rivera", phone: "555-010-0101", email });
  await b.addClient({ name: "Riley Rivera", phone: "555-010-0303", email });

  const { client, context, day } = await fromPortal(browser, info, b.slug, email);
  await client.getByLabel("Or pick another date").fill(day);
  await client.getByRole("radio", { name: "9:00 AM", exact: true }).check();
  const who = client.getByRole("radiogroup", { name: "Who is this appointment for?" });
  await expect(who.getByRole("radio")).toHaveCount(2);
  await expect(client.getByLabel("Your name")).toHaveCount(0);
  await expectAccessible(client, "booking: choose the family member");
  await who.getByRole("radio", { name: "Riley Rivera" }).check();
  await expect(client.getByLabel("Your name")).toHaveValue("Riley Rivera");
  await expect(client.getByLabel("Phone", { exact: true })).toHaveValue("555-010-0303");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: /^Book 60-minute massage on .+ at 9:00 AM/ }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await expect.poll(() => mailTo(email).filter((m) => m.includes("Your appointment is booked for")).length).toBe(1);

  // The waitlist is filled in too, and goes on the same record.
  await client.reload();
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByLabel("Or pick another date").fill(day);
  await client.getByRole("button", { name: "Join the waitlist" }).click();
  await client.getByRole("radiogroup", { name: "Who is waiting?" }).getByRole("radio", { name: "Jamie Rivera" }).check();
  await expect(client.getByLabel("Email")).toHaveValue(email);
  await expectAccessible(client, "waitlist filled in from the portal");
  await fitsNarrow(client);
  await client.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(client.getByRole("heading", { name: "You're on the waitlist" })).toBeFocused();
  expect((await b.clients()).map((c) => c.name).sort()).toEqual(["Jamie Rivera", "Riley Rivera"]);

  // Signed out for being idle, halfway through: told so, what they typed stays, and trying again books.
  await client.reload();
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByLabel("Or pick another date").fill(day);
  await client.getByRole("radio", { name: "1:00 PM", exact: true }).check();
  await who.getByRole("radio", { name: "Riley Rivera" }).check();
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await sql("UPDATE portal_sessions SET last_seen_at = now() - interval '31 minutes' WHERE business_id = $1", [b.businessId]);
  const late = client.getByRole("button", { name: /^Book 60-minute massage on .+ at 1:00 PM/ });
  await late.click();
  await expect(client.getByRole("alert")).toContainText("You were signed out of the client portal");
  await expect(client.getByLabel("Your name")).toHaveValue("Riley Rivera");
  await expect(client.getByLabel("Email")).toHaveValue(email);
  await expectAccessible(client, "signed out while booking");
  await late.click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await context.close();

  // A time someone else just took: told so, the form stays, and another time works.
  const again = await fromPortal(browser, info, b.slug, email);
  await again.client.getByLabel("Or pick another date").fill(day);
  await again.client.getByRole("radio", { name: "2:00 PM", exact: true }).check();
  await again.client.getByRole("radio", { name: "Jamie Rivera" }).check();
  await again.client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await again.client.route("**/api/portal/*/book", (r) => r.fulfill({ status: 409, json: { error: "slot_taken", message: "Sorry, that time was just taken. Please choose another." } }), { times: 1 });
  await again.client.getByRole("button", { name: /^Book 60-minute massage on .+ at 2:00 PM/ }).click();
  await expect(again.client.getByRole("alert")).toContainText("that time was just taken");
  await expect(again.client.getByRole("alert")).toBeInViewport();
  await again.client.getByRole("radio", { name: "3:00 PM", exact: true }).check();
  await expect(again.client.getByLabel("Your name")).toHaveValue("Jamie Rivera");
  await again.client.reload();

  // Someone else on this phone: empty fields, like anyone.
  await again.client.getByRole("radio", { name: /60-minute massage/ }).check();
  await again.client.getByLabel("Or pick another date").fill(day);
  await again.client.getByRole("radio", { name: "11:00 AM", exact: true }).check();
  await again.client.getByRole("button", { name: "None of these" }).click();
  await expect(again.client.getByLabel("Your name")).toHaveValue("");
  await expect(again.client.getByLabel("Email")).toHaveValue("");
  await again.context.close();
});
