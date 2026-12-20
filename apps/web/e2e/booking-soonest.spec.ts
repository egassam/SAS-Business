import { expect, test, type Page } from "@playwright/test";
import { emailedCode, expectAccessible, massagePractice, uid } from "./helpers";

/** Soonest openings and "Who would you like?" on online booking (owner, 2026-12-20). */

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("a client books one of the soonest openings, with the person they choose", async ({ page, browser, baseURL }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const ownerId = me.user.id as string;
  const api = async (method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const r = await page.request.fetch(`/api/businesses/${businessId}${url}`, { method, headers: H, ...(data ? { data } : {}) });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const slug = `soonest-${info.project.name}-${uid()}`;
  const svc = ((await api("GET", "/services")).services as Array<{ id: string; name: string }>).find((s) => s.name === "60-minute massage")!;
  // The owner works mornings, every day.
  await api("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
  await api("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 24, bufferMinutes: 0, bookableServiceIds: [svc.id] });

  // A second massage therapist joins and works afternoons.
  const email = `pat${uid()}@example.com`;
  const token = (await api("POST", "/team/invites", { email, role: "staff", specialty: "massage" })).token as string;
  const use = info.project.use;
  const patCtx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const pat = patCtx.request;
  await pat.post("/api/auth/register", { headers: H, data: { name: "Pat Kneader", email, password: "a long test password" } });
  expect((await pat.post("/api/team/invite/accept", { headers: H, data: { token } })).ok()).toBeTruthy();
  await pat.post("/api/auth/mfa/enable", { headers: H, data: { code: await emailedCode(email, () => pat.post("/api/auth/mfa/setup", { headers: H, data: {} })) } });
  const patId = (await (await pat.get("/api/auth/me")).json()).user.id as string;
  await patCtx.close();
  await api("PUT", `/staff/${patId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 780, endMinute: 1020 })) });

  // The client's page.
  const clientCtx = await browser.newContext({ ...use, timezoneId: "America/Chicago" });
  const client = await clientCtx.newPage();
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();

  const who = client.getByRole("group", { name: "2. Who would you like?" });
  await expect(who.getByRole("radio", { name: /Anyone/ })).toBeChecked();
  await expect(who.getByRole("radio", { name: "Casey" })).toBeVisible();
  await expect(who.getByRole("radio", { name: "Pat" })).toBeVisible();

  // Anyone: 5 soonest openings, the first a morning time (9:00 AM, the owner's start, after the 24 hours' notice).
  const soon = client.getByRole("group", { name: "3. Soonest openings" });
  await expect(soon.getByRole("radio")).toHaveCount(5);
  await expect(client.getByText("Or choose a day and time below.")).toBeVisible();
  await expectAccessible(client, "booking page with soonest openings");

  // Pat: only Pat's afternoon times.
  await who.getByRole("radio", { name: "Pat" }).check();
  const patSoon = client.getByRole("group", { name: "3. Soonest openings with Pat" });
  await expect(patSoon.getByRole("radio")).toHaveCount(5);
  for (const label of await patSoon.getByRole("radio").evaluateAll((els) => els.map((e) => e.parentElement?.textContent ?? ""))) expect(label).toMatch(/at ([1-4]:\d\d) PM$/);

  // Tapping one goes to its day and picks its time below.
  const first = patSoon.getByRole("radio").first();
  const firstLabel = (await first.evaluate((e) => e.parentElement?.textContent ?? "")).trim();
  const time = /at (.+)$/.exec(firstLabel)![1]!;
  await first.check();
  await expect(client.getByRole("group", { name: /^5\. Choose a time on/ }).getByRole("radio", { name: time, exact: true })).toBeChecked();
  await expect(client.getByRole("group", { name: "6. Your details" })).toBeVisible();

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = client.viewportSize()!;
  await client.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.setViewportSize(size);
  await client.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.evaluate(() => (document.documentElement.style.fontSize = ""));

  await client.getByLabel("Your name").fill("Morgan Soon");
  await client.getByLabel("Email").fill(`morgan${uid()}@example.com`);
  await client.getByLabel("Phone").fill("555-010-4242");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: new RegExp(`^Book 60-minute massage on .+ at ${time}`) }).click();
  await expect(client.getByRole("heading", { name: /^Thanks!/ })).toBeFocused();
  await expect(client.getByText(/You asked for 60-minute massage with Pat on/)).toBeVisible();
  await expectAccessible(client, "booking confirmation with a person");

  // That time is gone from Pat's soonest openings.
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByRole("group", { name: "2. Who would you like?" }).getByRole("radio", { name: "Pat" }).check();
  await expect(client.getByRole("group", { name: "3. Soonest openings with Pat" }).getByRole("radio", { name: firstLabel, exact: true })).toHaveCount(0);
  await clientCtx.close();
});
