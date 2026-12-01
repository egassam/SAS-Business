import { expect, test, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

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

test("front desk: sees nothing until the agreement is signed, then names and the schedule, never notes", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = (await call(page, "GET", "/api/auth/me")).json;
  const b = `/api/businesses/${me.businesses[0].id}`;
  const jamie = (await call(page, "POST", `${b}/clients`, { name: "Jamie Desk", phone: "555-0100" })).json.id as string;
  await call(page, "POST", `${b}/appointments`, { staffUserId: me.user.id, clientId: jamie, date: TOMORROW, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });

  // The owner invites a front desk person from the Team page.
  await page.goto("/team");
  await page.getByRole("button", { name: "Front desk / scheduler" }).click();
  await expect(page.getByText(/never notes, form answers or health details/)).toBeVisible();
  const email = `desk${Date.now()}@example.com`;
  await page.getByLabel("Their name (optional)").fill("Robin Desk");
  await page.getByLabel("Their email").fill(email);
  await page.getByRole("button", { name: "Get an invitation link" }).click();
  const link = await page.getByLabel(/Link for Robin Desk/).inputValue();
  const token = link.split("#")[1];
  await expectAccessible(page, "team page with front desk");

  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const desk = await ctx.newPage();
  await desk.goto("/");
  await call(desk, "POST", "/api/auth/register", { name: "Robin Desk", email, password: "a long test password" });
  expect((await call(desk, "POST", "/api/team/invite/accept", { token })).status).toBe(200);
  const { secret } = (await call(desk, "POST", "/api/auth/mfa/setup", {})).json;
  await call(desk, "POST", "/api/auth/mfa/enable", { code: new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate() });

  // Before signing: a prompt, and the visit shows only as Busy.
  await desk.goto(`/schedule?date=${TOMORROW}&view=day`);
  await expect(desk.getByText("Sign the confidentiality agreement first.")).toBeVisible();
  await expect(desk.getByText("Busy", { exact: true })).toBeVisible();
  await expect(desk.getByText("Jamie Desk")).toHaveCount(0);

  // Sign it.
  await desk.getByRole("link", { name: "Read and sign it" }).click();
  await expect(desk.getByRole("heading", { level: 1, name: "Confidentiality agreement" })).toBeVisible();
  await expectAccessible(desk, "agreement page");
  await noHorizontalScroll(desk);
  await desk.getByRole("button", { name: "Sign the agreement" }).click();
  await expect(desk.getByText("Check the box to agree.")).toBeVisible();
  await desk.getByRole("checkbox", { name: /I have read this agreement/ }).check();
  await desk.getByRole("button", { name: "Sign the agreement" }).click();

  // Now: names on the schedule, and a client page without notes.
  await desk.goto(`/schedule?date=${TOMORROW}&view=day`);
  await expect(desk.getByText("Sign the confidentiality agreement first.")).toHaveCount(0);
  await expect(desk.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Desk/ })).toBeVisible();
  await desk.goto(`/clients/${jamie}`);
  await expect(desk.getByRole("heading", { level: 1, name: /Jamie Desk/ })).toBeVisible();
  await expect(desk.getByText(/Front desk view/)).toBeVisible();
  await expect(desk.getByRole("heading", { name: "SOAP notes" })).toHaveCount(0);
  await expectAccessible(desk, "client page, front desk view");

  // The owner sees that Robin signed.
  await page.goto("/team");
  await expect(page.getByRole("region", { name: /On your team/ })).toContainText("Agreement signed");
  await ctx.close();
});
