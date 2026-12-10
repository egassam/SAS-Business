import { expect, test, type Page } from "@playwright/test";
import { emailedCode, expectAccessible, massagePractice, uid } from "./helpers";

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const TOMORROW = plusDays(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()), 1);

function call(page: Page, method: string, url: string, body?: object) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    },
    { method, url, body },
  );
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("schedule columns: a day by room or by person, remembered; busy visits show their room", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = (await call(page, "GET", "/api/auth/me")).json;
  const b = `/api/businesses/${me.businesses[0].id}`;
  const room1 = (await call(page, "POST", `${b}/rooms`, { name: "Room 1" })).json.id as string;
  const room2 = (await call(page, "POST", `${b}/rooms`, { name: "Room 2" })).json.id as string;

  // A second provider joins.
  const email = `chiro${uid()}@example.com`;
  const { token } = (await call(page, "POST", `${b}/team/invites`, { name: "Casey Chiro", email, role: "staff", specialty: "chiropractic" })).json;
  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const chiro = await ctx.newPage();
  await chiro.goto("/");
  await call(chiro, "POST", "/api/auth/register", { name: "Casey Chiro", email, password: "a long test password" });
  await call(chiro, "POST", "/api/team/invite/accept", { token });
  await call(chiro, "POST", "/api/auth/mfa/enable", { code: await emailedCode(email, () => call(chiro, "POST", "/api/auth/mfa/setup", {})) });
  const chiroId = (await call(chiro, "GET", "/api/auth/me")).json.user.id as string;

  // Both book 10 AM, in different rooms; one more visit has no room.
  // A service that doesn't use a room (a phone consult, say).
  const services = (await call(page, "GET", `${b}/services`)).json.services as Array<{ id: string; name: string }>;
  const noRoom = services[0]!.id;
  expect((await call(page, "PUT", `${b}/services/${noRoom}/rooms`, { usesRoom: false, roomIds: [] })).status).toBe(200);
  const book = async (who: Page, name: string, staffUserId: string, startMinute: number, roomId?: string, serviceId?: string) => {
    const clientId = (await call(who, "POST", `${b}/clients`, { name })).json.id as string;
    const appt = await call(who, "POST", `${b}/appointments`, { staffUserId, clientId, serviceId, date: TOMORROW, startMinute, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
    expect(appt.status, JSON.stringify(appt.json)).toBe(201);
    if (roomId) expect((await call(who, "PUT", `${b}/appointments/${appt.json.id}/room`, { roomId })).status).toBe(200);
  };
  await book(page, "Jamie Rivera", me.user.id, 600, room1);
  await book(chiro, "Sam Lee", chiroId, 600, room2);
  await book(page, "Taylor Kim", me.user.id, 780, undefined, noRoom);

  await page.goto(`/schedule?date=${TOMORROW}&view=day`);
  const columns = page.getByRole("group", { name: "Columns" });
  await expect(columns.getByRole("button", { name: "All together" })).toHaveAttribute("aria-pressed", "true");

  // By room: a column per room, and one for the visit with no room.
  await columns.getByRole("button", { name: "By room" }).click();
  await expect(page.getByRole("group", { name: /^Room 1, / })).toContainText("Jamie Rivera");
  await expect(page.getByRole("group", { name: /^Room 2, / })).toContainText(/Busy\s*· Casey Chiro · Room 2/);
  await expect(page.getByRole("group", { name: /^No room, / })).toContainText("Taylor Kim");
  await expectAccessible(page, "schedule by room");
  await noHorizontalScroll(page);
  if (process.env.SCREENSHOT_DIR) await page.locator(".cal-grid").screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-by-room.png` });

  // Remembered on this device.
  await page.reload();
  await expect(page.getByRole("group", { name: "Columns" }).getByRole("button", { name: "By room" })).toHaveAttribute("aria-pressed", "true");

  // By person.
  await page.getByRole("group", { name: "Columns" }).getByRole("button", { name: "By person" }).click();
  const mine = page.getByRole("group", { name: /^Casey Therapist, / });
  await expect(mine).toContainText("Jamie Rivera");
  await expect(mine).toContainText("Taylor Kim");
  await expect(page.getByRole("group", { name: /^Casey Chiro, / })).toContainText("Busy");
  await expectAccessible(page, "schedule by person");
  await noHorizontalScroll(page);

  // The other provider sees the owner's visit as Busy, with its room, and their own in full.
  await chiro.goto(`/schedule?date=${TOMORROW}&view=day`);
  await expect(chiro.getByText(/Busy\s*· Casey Therapist · Room 1/)).toBeVisible();
  await expect(chiro.getByText("Jamie Rivera")).toHaveCount(0);
  await expect(chiro.getByRole("button", { name: /Sam Lee/ })).toBeVisible();
  await ctx.close();
});
