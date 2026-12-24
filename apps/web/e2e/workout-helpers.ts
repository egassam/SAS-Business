import { expect, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, mailTo, massagePractice, uid } from "./helpers";

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
export async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    const wide = overflow > 0 ? await page.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth).slice(-4).map((e) => `${e.tagName}.${e.className} "${(e.textContent ?? "").slice(0, 30)}"`).join(" | ")) : "";
    expect(overflow, `${name} ${zoom} ${wide}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}
export const H = { "x-sas-request": "1" };

export async function sql(q: string, values: unknown[]) {
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(q, values);
  await db.end();
}

/** A practice with workouts on, the app's list added, and a client. */
export async function gym(page: Page) {
  await massagePractice(page);
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const business = await (await page.request.get(base)).json();
  const modules = (business.business ?? business).modules as string[];
  expect((await page.request.put(`${base}/modules`, { headers: H, data: { modules, menuOff: ["insurance", "job_addresses", "estimates"] } })).ok()).toBe(true);
  // Online, the app's own address is always known; the test server has none.
  await sql("UPDATE businesses SET public_base_url = 'https://app.example.com' WHERE id = $1", [businessId]);
  const email = `member${uid()}@example.com`;
  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email } })).json()).id as string;
  return { base, email, clientId, businessId };
}

const everyDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 }));
/** A cleaning business taking bookings online, with the portal and email on, and a client. */
export async function cleaning(page: Page) {
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Cleaner");
  await page.getByLabel("Email").fill(`clean${uid()}@example.com`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Bright Fake Cleaning");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "House or office cleaning" }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const slug = `clean-${uid()}`;
  const send = async (method: "POST" | "PUT", url: string, data: object) => {
    const r = await page.request.fetch(`${base}${url}`, { method, headers: H, data });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  const serviceId = (await send("POST", "/services", { name: "House cleaning", durationMinutes: 60, priceCents: 12000 })).id as string;
  await send("PUT", `/staff/${me.user.id}/hours`, { hours: everyDay });
  await send("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [serviceId], portalEnabled: true });
  await send("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "owner@example.com", password: "test-password", fromName: "Bright Fake Cleaning", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  await sql("UPDATE businesses SET public_base_url = 'https://app.example.com' WHERE id = $1", [businessId]);
  const email = `jamie${uid()}@example.com`;
  const clientId = (await send("POST", "/clients", { name: "Jamie Rivera", email, phone: "555-010-0101" })).id as string;
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  return { base, businessId, slug, send, serviceId, email, clientId, today, ownerId: me.user.id as string };
}

/** Signs a phone in with the emailed code. */
export async function signIn(m: Page, email: string) {
  await m.getByLabel("Email").fill(email);
  await m.getByRole("button", { name: "Email me a code" }).click();
  await expect(m.getByLabel("6-digit code")).toBeFocused();
  const code = () => mailTo(email).map((x) => /^Subject: (\d{6}) is your sign-in code/m.exec(x)?.[1]).filter(Boolean).at(-1);
  await expect.poll(code).toBeTruthy();
  await m.getByLabel("6-digit code").fill(code()!);
  await m.getByRole("button", { name: "Sign in" }).click();
}
