import { expect, test, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import { expectAccessible, massagePractice } from "./helpers";

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const TOMORROW = plusDays(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()), 1);

/** A JSON request from inside the page (signed in as that page's person). */
function call(page: Page, method: string, url: string, body?: object) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    },
    { method, url, body },
  );
}

test("privacy: providers see only their own clients; others' visits are Busy; sharing with the client's OK", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = (await call(page, "GET", "/api/auth/me")).json;
  const b = `/api/businesses/${me.businesses[0].id}`;
  const jamie = (await call(page, "POST", `${b}/clients`, { name: "Jamie Private" })).json.id as string;
  await call(page, "POST", `${b}/appointments`, { staffUserId: me.user.id, clientId: jamie, date: TOMORROW, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });

  // A chiropractor joins (their own browser), with two-step sign-in as this health-care business requires.
  const email = `chiro${Date.now()}@example.com`;
  const { token } = (await call(page, "POST", `${b}/team/invites`, { name: "Casey Chiro", email, role: "staff", specialty: "chiropractic" })).json;
  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const chiro = await ctx.newPage();
  await chiro.goto("/");
  await call(chiro, "POST", "/api/auth/register", { name: "Casey Chiro", email, password: "a long test password" });
  await call(chiro, "POST", "/api/team/invite/accept", { token });
  const { secret } = (await call(chiro, "POST", "/api/auth/mfa/setup", {})).json;
  await call(chiro, "POST", "/api/auth/mfa/enable", { code: new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate() });

  // The chiropractor sees none of the owner's clients, and the owner's visit only as Busy.
  await chiro.goto("/clients");
  await expect(chiro.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
  await expect(chiro.getByText("Jamie Private")).toHaveCount(0);
  await chiro.goto(`/schedule?date=${TOMORROW}&view=day`);
  await expect(chiro.getByText("Busy", { exact: true })).toBeVisible();
  await expect(chiro.getByText("Jamie Private")).toHaveCount(0);
  await expect(chiro.getByRole("button", { name: /10:00 AM – 11:00 AM/ })).toHaveCount(0); // nothing to open
  await expectAccessible(chiro, "schedule with another provider's busy visit");

  // The owner records Jamie's OK to share with the chiropractor.
  await page.goto(`/clients/${jamie}`);
  const sharing = page.getByRole("region", { name: "Who can see Jamie's information" });
  await expect(sharing).toContainText("Shared with: nobody else");
  await sharing.getByRole("button", { name: "Change who can see it" }).click();
  await sharing.getByRole("checkbox", { name: "Casey Chiro (Chiropractor)" }).check();
  await sharing.getByRole("button", { name: "Save" }).click();
  await expect(sharing.getByText("Check the box to confirm Jamie agreed.")).toBeVisible();
  await sharing.getByRole("checkbox", { name: /Jamie agreed to share/ }).check();
  await expectAccessible(page, "client sharing");
  await sharing.getByRole("button", { name: "Save" }).click();
  await expect(sharing).toContainText("Shared with: Casey Chiro (Chiropractor)");

  // Now the chiropractor sees Jamie and the visit.
  await chiro.goto("/clients");
  await expect(chiro.getByText("Jamie Private")).toBeVisible();
  await chiro.goto(`/schedule?date=${TOMORROW}&view=day`);
  await expect(chiro.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Private/ })).toBeVisible();
  await ctx.close();
});
