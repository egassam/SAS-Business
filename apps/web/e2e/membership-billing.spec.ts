import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// Fake data only. A stand-in for Stripe.js: a card number box; the token says it's a credit card.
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
    createConfirmationToken: function () {
      if (!options.wallets || options.wallets.link !== "never") return Promise.resolve({ error: { message: "Link should be off." } });
      return Promise.resolve({ confirmationToken: { id: "ctoken_credit" + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("memberships online: a plan on the Join page, joining with a card, the member's own page, and a freeze request staff approve", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(180_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const slug = `healing-${Date.now() % 1_000_000}-${Math.floor(Math.random() * 1000)}`;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2, booking_slug = $3 WHERE id = $1", [businessId, new URL(page.url()).origin, slug]);
  await db.end();

  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();

  // A household plan offered on the Join page.
  await page.goto("/memberships/plans");
  await page.getByRole("button", { name: "Make a plan" }).click();
  await page.getByLabel("Plan name").fill("Household");
  await page.getByLabel("Price a month").fill("49");
  await page.getByRole("radio", { name: /Extra household members/ }).check();
  await page.getByLabel("Price for each extra person").fill("20");
  await page.getByLabel("Most people, the payer included").fill("3");
  await page.getByRole("checkbox", { name: /Offer on the Join page/ }).check();
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.getByText(/On the Join page/)).toBeVisible();

  await page.goto("/memberships");
  await page.getByRole("link", { name: "Join page and QR sign" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Join page and QR sign" })).toBeVisible();
  await expect(page.getByRole("img", { name: "QR code to the Join page" })).toBeVisible();
  await expectAccessible(page, "join page QR sign");

  // Someone joins on their own phone.
  const phone = await browser.newContext({ ...info.project.use });
  const joiner = await phone.newPage();
  await joiner.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await joiner.goto(`/join/${slug}`);
  await expect(joiner.getByRole("heading", { level: 1, name: "Become a member of Healing Hands Massage" })).toBeVisible();
  await expect(joiner.getByRole("radio", { name: /Household/ })).toBeChecked();
  await joiner.getByLabel("Your full name", { exact: true }).fill("Pat Rivera");
  await joiner.getByLabel("Your email").fill("pat.rivera@example.com");
  await joiner.getByLabel("Your phone").fill("(555) 010-3333");
  await joiner.getByRole("button", { name: "Add a person" }).click();
  await joiner.getByRole("group", { name: "Person 2" }).getByLabel("Full name").fill("Sam Rivera");
  await joiner.getByRole("button", { name: "Review" }).click();
  await expect(joiner.getByRole("alert")).toContainText("Agree to the membership terms");
  await joiner.getByRole("checkbox", { name: /I agree to the membership terms/ }).check();
  await joiner.getByRole("checkbox", { name: /parent or guardian/ }).check();
  await joiner.getByLabel("Type your full name to sign").fill("Pat Rivera");
  await joiner.getByLabel("Card number").fill("4242 4242 4242 4242");
  await expectAccessible(joiner, "join page");
  await joiner.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(joiner)).toBeLessThanOrEqual(0);
  await joiner.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(joiner)).toBeLessThanOrEqual(0);
  await joiner.evaluate(() => (document.documentElement.style.fontSize = ""));
  await joiner.getByRole("button", { name: "Review" }).click();
  await expect(joiner.getByRole("heading", { name: "Review and pay" })).toBeFocused();
  await expect(joiner.getByText("First month for 2 people")).toBeVisible();
  await expectAccessible(joiner, "join review");
  await joiner.getByRole("button", { name: "Pay $69.00 and join" }).click();
  await expect(joiner.getByRole("heading", { name: "Welcome! You're a member." })).toBeVisible();
  await expectAccessible(joiner, "joined");

  // Their own page: check-in codes, the card on file, and asking to freeze.
  await joiner.getByRole("link", { name: "Open my membership" }).click();
  await expect(joiner.getByRole("heading", { level: 1, name: "Your membership at Healing Hands Massage" })).toBeVisible();
  await expect(joiner.getByRole("list", { name: "Check-in codes" }).getByRole("listitem")).toHaveCount(2);
  await expect(joiner.getByText("Paid automatically with your Visa ending 4242.")).toBeVisible();
  await expectAccessible(joiner, "member page");
  expect(await sideways(joiner)).toBeLessThanOrEqual(0);
  await joiner.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(joiner)).toBeLessThanOrEqual(0);
  await joiner.evaluate(() => (document.documentElement.style.fontSize = ""));
  await joiner.getByRole("button", { name: "Ask to freeze" }).click();
  const plus = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  await joiner.getByLabel("First day").fill(plus(10));
  await joiner.getByLabel("Last day").fill(plus(40));
  await expectAccessible(joiner, "member freeze request");
  await joiner.getByRole("button", { name: "Send request" }).click();
  await expect(joiner.getByRole("status").filter({ hasText: "will answer by email" }).first()).toBeVisible();
  await phone.close();

  // Staff approve the freeze; the membership shows the saved card.
  await page.goto("/memberships");
  const asked = page.getByRole("region", { name: /Asked to freeze/ });
  await expect(asked).toContainText("Pat Rivera");
  await expectAccessible(page, "memberships with a freeze request");
  await asked.getByRole("button", { name: /Approve/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Approved Pat Rivera's freeze" })).toBeVisible();
  await page.getByRole("link", { name: /Pat Rivera/ }).first().click();
  await expect(page.getByText(/paid automatically with Visa ending 4242/)).toBeVisible();
  await expect(page.getByText(/Freezes from/)).toBeVisible();
  await page.getByRole("button", { name: "Show the member's page" }).click();
  await expect(page.getByRole("img", { name: "QR code to the member's page" })).toBeVisible();
  await expectAccessible(page, "membership automatic payments");
});
