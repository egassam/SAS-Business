import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, uid } from "./helpers";

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

function call(page: Page, method: string, url: string, body?: object) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    },
    { method, url, body },
  );
}

test("text reminders: the owner turns them on, ticks a client's OK, and clients can agree when booking", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const me = (await call(page, "GET", "/api/auth/me")).json;
  const b = `/api/businesses/${me.businesses[0].id}`;

  // Without its own texting number the business can't turn texts on.
  await page.goto("/email");
  await expect(page.getByRole("checkbox", { name: /Send reminder texts/ })).toBeDisabled();
  await expect(page.getByText(/phone carriers want each business to have its own approved texting number/)).toBeVisible();
  await expectAccessible(page, "email and reminders without a texting number");
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET text_number_id = $2 WHERE id = $1", [me.businesses[0].id, `phone-${me.businesses[0].id}`]);
  await db.query("INSERT INTO texting_addons (business_id, status, approved_at) VALUES ($1, 'on', now())", [me.businesses[0].id]);
  await db.end();
  await page.goto("/");

  // Email and reminders: turn on reminder texts (no email account needed for texts).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Email and reminders/ }).click();
  const texts = page.getByRole("checkbox", { name: /Send reminder texts/ });
  await expect(texts).not.toBeChecked();
  await texts.check();
  await page.getByRole("button", { name: "Save reminder settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent texts" })).toBeVisible();
  await expectAccessible(page, "email and reminders with texts on");
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Send reminder texts/ })).toBeChecked();

  // A client's page: tick it after they say yes.
  const clientId = (await call(page, "POST", `${b}/clients`, { name: "Jamie Rivera", phone: "(785) 555-0142" })).json.id as string;
  await page.goto(`/clients/${clientId}`);
  const ok = page.getByRole("checkbox", { name: /Text appointment reminders/ });
  await expect(ok).toHaveAccessibleDescription(/Tick only after Jamie says yes to texts at \(785\) 555-0142/);
  await ok.check();
  await expectAccessible(page, "client page with text OK");
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Text appointment reminders/ })).toBeChecked();

  // Online booking offers the tick box.
  await call(page, "PUT", `${b}/staff/${me.user.id}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  const slug = `texts-${info.project.name}-${uid()}`;
  expect((await call(page, "PUT", `${b}/booking/settings`, { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0 })).status).toBe(200);
  const ctx = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await ctx.newPage();
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await client.getByLabel("Or pick another date").fill(plusDays(today, 2));
  await client.getByRole("radio", { name: "10:00 AM", exact: true }).check();
  await client.getByLabel("Your name").fill("Riley Booker");
  await client.getByLabel("Email").fill(`riley${uid()}@example.com`);
  await client.getByLabel("Phone").fill("(785) 555-0177");
  const tick = client.getByRole("checkbox", { name: /Text me appointment reminders/ });
  await expect(tick).not.toBeChecked();
  await expect(tick).toHaveAccessibleDescription(/Reply STOP to stop/);
  await expect(client.getByRole("link", { name: "Texting terms" })).toHaveAttribute("href", `/sms-terms/${slug}`);
  await expect(client.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy");
  await expectAccessible(client, "booking page with text tick box");
  await tick.check();
  // The texting terms name this business.
  const terms = await ctx.newPage();
  await terms.goto(`/sms-terms/${slug}`);
  const businessName = me.businesses[0].name as string;
  await expect(terms.getByRole("heading", { level: 1, name: `${businessName} appointment reminder texts: terms` })).toBeVisible();
  await expect(terms.getByRole("main")).toContainText(`Each text starts with "${businessName}"`);
  await expectAccessible(terms, "a business's texting terms");
  await noHorizontalScroll(terms);
  // While the carriers approve the number, the box says texts aren't being sent yet.
  await terms.route(`**/api/book/${slug}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), textsSoon: true } });
  });
  await terms.goto(`/book/${slug}`);
  await terms.getByRole("radio", { name: /60-minute massage/ }).check();
  await terms.getByLabel("Or pick another date").fill(plusDays(today, 2));
  await terms.getByRole("radio", { name: "10:00 AM", exact: true }).check();
  await expect(terms.getByRole("checkbox", { name: /Text me appointment reminders/ })).toHaveAccessibleDescription(/Texts are starting soon: until then, none are sent/);
  await expectAccessible(terms, "booking page before texts start");
  await terms.close();
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: /^Book 60-minute massage/ }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await ctx.close();

  // The new client's page shows their OK.
  const list = (await call(page, "GET", `${b}/clients`)).json.clients as Array<{ id: string; name: string }>;
  await page.goto(`/clients/${list.find((c) => c.name === "Riley Booker")!.id}`);
  await expect(page.getByRole("checkbox", { name: /Text appointment reminders/ })).toBeChecked();
});

test("text reminders: the texting terms and privacy policy are public and readable", async ({ page }) => {
  await page.goto("/sms-terms");
  await expect(page.getByRole("heading", { level: 1, name: "Appointment reminder texts: terms" })).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Message and data rates may apply");
  await expect(page.getByRole("main")).toContainText("Reply HELP for help");
  await expectAccessible(page, "texting terms");
  await noHorizontalScroll(page);
  await page.getByRole("link", { name: "privacy policy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "No SAS Business privacy policy" })).toBeVisible();
  // Every company that receives information is listed (owner, 2026-12-24).
  const who = page.getByRole("region", { name: "5. Who else sees it" });
  for (const name of ["Amazon Web Services", "Stripe", "Google", "Yahoo", "Apple", "Microsoft", "Meta", "Plaid", "Kisi", "Venmo", "phone carriers"]) await expect(who).toContainText(name);
  await expect(page.getByRole("main")).toContainText("No mobile information is shared with third parties or affiliates for marketing or promotional purposes.");
  await expectAccessible(page, "privacy policy");
  await noHorizontalScroll(page);
});
