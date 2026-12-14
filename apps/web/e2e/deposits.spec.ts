import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

/** A stand-in for Stripe.js (as in online-gifts.spec.ts): 4000 0027 6000 3184 asks for the bank's check. */
const FAKE_STRIPE_JS = `
window.Stripe = function () {
  var options = {};
  return {
    elements: function () {
      return {
        create: function (_type, o) {
          options = o || {};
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
    createConfirmationToken: function (args) {
      var bd = (options.fields && options.fields.billingDetails) || {};
      var passed = (args && args.params && args.params.payment_method_data && args.params.payment_method_data.billing_details) || {};
      var missing = ["name", "email", "phone"].filter(function (f) { return (bd === "never" || bd[f] === "never") && passed[f] === undefined; });
      if (missing.length) return Promise.resolve({ error: { message: 'You specified "never" for fields.billing_details.' + missing[0] + ' when creating the payment Element, but did not pass it when calling stripe.createConfirmationToken().' } });
      if (!options.wallets || options.wallets.link !== "never") return Promise.resolve({ error: { message: "Link should be off: no buyer email or phone goes to Stripe." } });
      var n = document.getElementById("fake-card").value.replace(/\\s/g, "");
      var kind = n === "4000056655665556" ? "debit" : n === "4000002760003184" ? "credit3ds" : "credit";
      return Promise.resolve({ confirmationToken: { id: "ctoken_" + kind + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;

test("deposits for online booking: set per service, paid when booking, taken off at checkout, refunded by the owner; times grouped by part of day", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(150_000);
  await massagePractice(page);

  // Working hours every day, Stripe connected, online booking on.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();
  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();
  await page.goto("/online-booking");
  const slug = `deposit-${info.project.name}-${uid()}`;
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByLabel("Minimum notice in hours").fill("0");
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();

  // A $20 deposit on the 60-minute massage ($90).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Services/ }).click();
  await page.getByRole("button", { name: "Change price, deposit or who does it for 60-minute massage" }).click();
  await page.getByLabel("Price of 60-minute massage in dollars").fill("90");
  await expect(page.getByRole("group", { name: "Deposit when booking online" })).toBeVisible();
  await page.getByRole("radio", { name: "A dollar amount" }).check();
  await page.getByLabel("Deposit in dollars").fill("200");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("The deposit can't be more than the price.")).toBeVisible();
  await expectAccessible(page, "service deposit form");
  await page.getByLabel("Deposit in dollars").fill("20");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "now costs $90.00" })).toBeVisible();
  await expect(page.getByText(/\$20\.00 deposit online/)).toBeVisible();

  // The client books: times under Morning and Afternoon, the deposit paid by card (with the bank's check).
  const clientContext = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await clientContext.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(`/book/${slug}`);
  await expect(client.getByRole("radio", { name: /60-minute massage.*\$20\.00 deposit when you book/ })).toBeVisible();
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const day = plusDays(today, 3);
  await client.getByLabel("Or pick another date").fill(day);
  await expect(client.getByRole("heading", { name: "Morning" })).toBeVisible();
  await expect(client.getByRole("group", { name: "Afternoon" }).getByRole("radio", { name: "2:00 PM" })).toBeVisible();
  await expect(client.getByRole("group", { name: "Morning" }).getByRole("radio", { name: "2:00 PM" })).toHaveCount(0);
  await client.getByRole("group", { name: "Morning" }).getByRole("radio", { name: "10:15 AM" }).check();
  await client.getByLabel("Your name").fill("Riley Deposit");
  await client.getByLabel("Email").fill("riley.deposit@example.com");
  await client.getByLabel("Phone").fill("555-010-4242");
  await expect(client.getByRole("heading", { name: "Deposit: $20.00" })).toBeVisible();
  await expect(client.getByRole("region", { name: "Cancellation policy" })).toContainText("Some services need a deposit when you book online.");
  await client.getByLabel("Card number").fill("4000 0027 6000 3184");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await expectAccessible(client, "booking page with a deposit");
  await client.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.getByRole("button", { name: "Pay $20.00 deposit and book" }).click();
  await expect(client.getByRole("heading", { name: /^Thanks!/ })).toBeFocused();
  await expect(client.getByText("Your deposit of $20.00 is paid. It comes off the price at your visit.")).toBeVisible();
  await expectAccessible(client, "booking confirmation with a deposit");
  await clientContext.close();

  // On the schedule: the deposit, taken off the price at checkout.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByLabel("Go to date").fill(day);
  await page.getByRole("button", { name: /10:15 AM – 11:15 AM\s*Riley Deposit/ }).click();
  await expect(page.getByText("$20.00 deposit paid online. It comes off the price at checkout.")).toBeVisible();
  await expectAccessible(page, "visit with a deposit");
  await page.getByRole("link", { name: "Check out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Use the $20.00 deposit paid online" })).toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "$70.00 is left to pay." })).toBeVisible();
  await expectAccessible(page, "checkout with a deposit");

  // The owner sends it back to the card instead.
  await page.goBack();
  await page.getByLabel("Go to date").fill(day);
  await page.getByRole("button", { name: /10:15 AM – 11:15 AM\s*Riley Deposit/ }).click();
  await page.getByRole("button", { name: "Refund the deposit to the card" }).click();
  await page.getByRole("button", { name: "Yes, refund $20.00" }).click();
  await expect(page.getByRole("status").filter({ hasText: "$20.00 deposit refunded to the card." })).toBeVisible();
});
