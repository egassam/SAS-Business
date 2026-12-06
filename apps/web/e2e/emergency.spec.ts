import { expect, test, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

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

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fits(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("emergency access: a provider opens a colleague's client from a Busy visit, ends it, and the owner reviews it", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = (await call(page, "GET", "/api/auth/me")).json;
  const b = `/api/businesses/${me.businesses[0].id}`;
  const jamie = (await call(page, "POST", `${b}/clients`, { name: "Jamie Private" })).json.id as string;
  await call(page, "POST", `${b}/appointments`, { staffUserId: me.user.id, clientId: jamie, date: TOMORROW, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });

  // A second massage therapist joins (their own browser), with two-step sign-in.
  const email = `cover${Date.now()}@example.com`;
  const { token } = (await call(page, "POST", `${b}/team/invites`, { name: "Robin Cover", email, role: "staff", specialty: "massage" })).json;
  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const robin = await ctx.newPage();
  await robin.goto("/");
  await call(robin, "POST", "/api/auth/register", { name: "Robin Cover", email, password: "a long test password" });
  await call(robin, "POST", "/api/team/invite/accept", { token });
  const { secret } = (await call(robin, "POST", "/api/auth/mfa/setup", {})).json;
  const code = () => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();
  await call(robin, "POST", "/api/auth/mfa/enable", { code: code() });

  // Searching by name: at least 3 letters, then the client shows with their provider.
  await robin.goto("/more");
  await robin.getByRole("link", { name: /Emergency access/ }).click();
  await expect(robin.getByRole("heading", { level: 1, name: "Emergency access" })).toBeVisible();
  await robin.getByLabel("Client's name").fill("ja");
  await robin.getByRole("button", { name: "Search" }).click();
  await expect(robin.getByRole("alert")).toContainText("at least 3 letters");
  await robin.getByLabel("Client's name").fill("jamie");
  await robin.getByRole("button", { name: "Search" }).click();
  await expect(robin.getByRole("radio", { name: /Jamie Private\s*Provider: Casey/ })).toBeVisible();
  await expectAccessible(robin, "emergency access search");

  // From the Busy visit on the schedule: that visit's client is chosen already.
  await robin.goto(`/schedule?date=${TOMORROW}&view=day`);
  await robin.getByRole("link", { name: /10:00 AM – 11:00 AM\s*Busy.*Emergency access/ }).click();
  await expect(robin.getByRole("heading", { name: "Open Jamie Private's record" })).toBeFocused();
  const open = robin.getByRole("button", { name: "Open record for 4 hours" });
  await expect(open).toBeDisabled();
  await robin.getByRole("radio", { name: "I'm covering for the client's provider" }).check();
  await robin.getByLabel(/What's happening/).fill("Casey is out today");
  await robin.getByRole("checkbox", { name: /I need this client's record/ }).check();
  await robin.getByLabel("Your password").fill("wrong password here");
  await robin.getByLabel("Two-step code").fill(code());
  await expectAccessible(robin, "emergency access form");
  await fits(robin);
  await open.click();
  await expect(robin.getByRole("alert")).toContainText("That password is not right.");
  await robin.getByLabel("Your password").fill("a long test password");
  await robin.getByLabel("Two-step code").fill(code());
  await open.click();

  // The client's record, with the banner.
  await expect(robin.getByRole("heading", { level: 1, name: "Jamie Private" })).toBeVisible();
  const banner = robin.getByRole("region", { name: "Emergency access" });
  await expect(banner).toContainText("This client isn't yours.");
  await expectAccessible(robin, "client opened with emergency access");
  await fits(robin);
  await banner.getByRole("button", { name: "End emergency access" }).click();
  await expect(robin.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
  await expect(robin.getByText("Jamie Private")).toHaveCount(0);
  await ctx.close();

  // The owner reviews it in the Activity log.
  await page.goto("/activity");
  const review = page.getByRole("region", { name: "Emergency access" });
  await expect(review).toContainText("1 to review.");
  await expect(review).toContainText("Robin Cover opened Jamie Private");
  await expect(review).toContainText("Reason: I'm covering for the client's provider");
  await expect(review).toContainText("Their words: Casey is out today");
  await expectAccessible(page, "emergency access review");
  await fits(page);
  await review.getByRole("button", { name: /^Appropriate/ }).click();
  await expect(review.getByRole("status").or(page.getByText("Marked Robin Cover's use as appropriate."))).toBeVisible();
  await expect(review).toContainText("Everything is reviewed.");
  await expect(review).toContainText("Reviewed: appropriate");
});
