import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

// Deposits for online booking and times grouped by part of the day (owner, 2026-12-14). Fake data only.

/** A stand-in for Stripe.js: a card number box (as in portal-pay.spec.ts). */
const FAKE_STRIPE_JS = `
window.Stripe = function () {
  return {
    elements: function () {
      return {
        create: function () {
          var el = {
            handler: null,
            on: function (_e, h) { el.handler = h; },
            mount: function (target) {
              target.innerHTML = '<div class="field"><label for="fake-card">Card number</label><input id="fake-card" inputmode="numeric" autocomplete="off"></div>';
              target.querySelector("input").addEventListener("input", function (e) {
                if (el.handler) el.handler({ complete: e.target.value.replace(/\\s/g, "").length >= 16 });
              });
            },
            unmount: function () {},
          };
          return el;
        },
        update: function () {},
        submit: function () { return Promise.resolve({}); },
      };
    },
    createConfirmationToken: function () {
      return Promise.resolve({ confirmationToken: { id: "ctoken_credit" + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;

/** No sideways scrolling at 320px wide, or with 200% text. */
async function noHorizontalScroll(page: Page) {
  const size = page.viewportSize()!;
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("online booking deposits: set per service, paid by card when booking, taken off at checkout; times by part of the day", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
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
  const slug = `deposit-${info.project.name}-${uid()}`;
  await api("PUT", "/stripe", { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
  const svc = ((await api("GET", "/services")).services as Array<{ id: string; name: string }>).find((s) => s.name === "60-minute massage")!;
  await api("PUT", `/services/${svc.id}`, { name: "60-minute massage", durationMinutes: 60, priceCents: 9000, taxable: false });
  // 9 AM to 7 PM every day: morning, afternoon and evening times.
  await api("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1140 })) });
  await api("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc.id] });

  // The owner asks for half the price as a deposit.
  await page.goto("/online-booking");
  const deposits = page.getByRole("region", { name: "Deposits" });
  await deposits.getByLabel("Deposit for 60-minute massage ($90.00)").selectOption("percent");
  await deposits.getByLabel("Percent of the price").fill("150");
  await deposits.getByRole("button", { name: "Save" }).click();
  await expect(deposits.getByText("Enter a percent from 1 to 100.")).toBeVisible();
  await deposits.getByLabel("Percent of the price").fill("50");
  await deposits.getByRole("button", { name: "Save" }).click();
  await expect(deposits.getByRole("status").filter({ hasText: "60-minute massage: a $45.00 deposit online." })).toBeVisible();
  await expectAccessible(page, "online booking: deposits");
  await noHorizontalScroll(page);

  // A client books and pays the deposit.
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(`/book/${slug}`);
  await expect(client.getByRole("radio", { name: /60-minute massage/ })).toBeVisible();
  await expect(client.getByText("$45.00 deposit to book")).toBeVisible();
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const day = plusDays(today, 3);
  await client.getByLabel("Or pick another date").fill(day);
  for (const part of ["Morning", "Afternoon", "Evening"]) await expect(client.getByRole("heading", { level: 3, name: part })).toBeVisible();
  await expect(client.getByRole("group", { name: "Morning" }).getByRole("radio", { name: "9:00 AM", exact: true })).toBeVisible();
  await expect(client.getByRole("group", { name: "Afternoon" }).getByRole("radio", { name: "1:00 PM", exact: true })).toBeVisible();
  await client.getByRole("group", { name: "Evening" }).getByRole("radio", { name: "5:00 PM", exact: true }).check();
  await client.getByLabel("Your name").fill("Jordan Deposit");
  await client.getByLabel("Email").fill(`jordan.${uid()}@example.com`);
  await client.getByLabel("Phone").fill("555-010-4545");
  await expect(client.getByRole("heading", { name: "Deposit: $45.00" })).toBeVisible();
  await client.getByLabel("Card number").fill("4242 4242 4242 4242");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await expectAccessible(client, "booking page: deposit");
  await noHorizontalScroll(client);
  await client.getByRole("button", { name: "Pay $45.00 deposit and book" }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await expect(client.getByText("Your $45.00 deposit is paid. It comes off the price at your visit.")).toBeVisible();
  await context.close();

  // At checkout the deposit comes off, from the client's account credit.
  const visit = ((await api("GET", `/appointments?from=${day}&to=${day}`)).visits as Array<{ appointmentId: string; deposit: { cents: number; status: string } | null }>)[0]!;
  expect(visit.deposit).toEqual({ cents: 4500, status: "paid" });
  await page.goto(`/checkout?appointmentId=${visit.appointmentId}&date=${day}`);
  await expect(page.getByLabel("Amount for payment 1")).toHaveValue("45.00");
  await expect(page.getByRole("radio", { name: /Account credit \(\$45\.00\)/ }).first()).toBeChecked();
  await expectAccessible(page, "checkout: deposit applied");
  // The rest of the price goes on the second payment without typing it.
  await expect(page.getByText(/Left empty, it's the rest: \$\d/)).toBeVisible();
  await page.getByRole("button", { name: /Complete sale/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt #/ })).toBeVisible();
});
