import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, uid } from "./helpers";

// Fake data only. Class packs (owner, 2026-12-17): the owner makes a pack and sets reminder emails, the desk sells
// one and refunds it, and a buyer pays for one online, then books and cancels a class from the pack's own page.

/** A stand-in for Stripe.js: a plain card number box (as in online-gifts.spec.ts). */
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

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fitsNarrow(page: Page) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(before);
}

/** Tomorrow in Chicago (the practice's time zone): a late class tomorrow is never inside the cancel cutoff. */
const tomorrow = () => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
};

test("class packs: set up, sold and refunded at the desk, bought online, and used from the pack's own page", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(180_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const slug = `packs-${uid()}`;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2, booking_slug = $3, classes_online = true WHERE id = $1", [me.businesses[0].id, new URL(page.url()).origin, slug]);
  await db.end();
  // A daily class, card payments and a client, through the API.
  await page.evaluate(async (start) => {
    const me = await (await fetch("/api/auth/me")).json();
    const b = me.businesses[0].id;
    const call = (method: string, url: string, body?: object) =>
      fetch(`/api/businesses/${b}${url}`, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) => r.json());
    await call("PUT", "/stripe", { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
    await call("POST", "/classes", {
      name: "Spin", description: "", instructorUserId: me.user.id, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 1380, durationMinutes: 45, capacity: 5, dropinCents: 1500, startsOn: start, endsOn: null,
    });
    await call("POST", "/clients", { name: "Jamie Rivera" });
  }, tomorrow());

  // The owner: reminder emails and a pack.
  await page.goto("/classes/setup");
  await expect(page.getByRole("heading", { level: 1, name: "Classes and rules" })).toBeVisible();
  const rules = page.getByRole("region", { name: "Booking rules" });
  await rules.getByLabel("Reminder email before class").selectOption("12");
  await rules.getByRole("button", { name: "Save rules" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rules saved." })).toBeVisible();
  await expect(rules.getByLabel("Reminder email before class")).toHaveValue("12");
  const packs = page.getByRole("region", { name: "Class packs" });
  await packs.getByRole("button", { name: "Add a class pack" }).click();
  await packs.getByLabel("Pack name").fill("5-class pack");
  await packs.getByLabel("Number of classes").fill("5");
  await packs.getByLabel("Price").fill("60");
  await packs.getByLabel("Days to use it, from purchase").fill("60");
  await expectAccessible(page, "new class pack form");
  await packs.getByRole("button", { name: "Save class pack" }).click();
  await expect(packs.getByRole("list", { name: "Class packs" })).toContainText("5 classes for $60.00");
  await expectAccessible(page, "class packs set up");
  await fitsNarrow(page);

  // The desk sells one, then the owner refunds it.
  await page.goto("/classes");
  await page.getByRole("link", { name: "Class packs" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Class packs" })).toBeVisible();
  await page.getByLabel("Client").selectOption({ label: "Jamie Rivera" });
  await page.getByLabel("Pack", { exact: true }).selectOption({ label: "5-class pack: 5 classes for $60.00 · use within 60 days" });
  await page.getByLabel("Paid by").selectOption("venmo");
  await expectAccessible(page, "sell a class pack");
  await page.getByRole("button", { name: "Sell for $60.00" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sold. Jamie Rivera has 5 classes." })).toBeVisible();
  const open = page.getByRole("list", { name: "Open class packs" });
  await expect(open).toContainText("5 classes left of 5");
  await expectAccessible(page, "open class packs");
  await fitsNarrow(page);
  await open.getByRole("button", { name: "Refund Jamie Rivera's pack" }).click();
  await open.getByLabel("Handed back by").selectOption("cash");
  await expectAccessible(page, "refund a class pack");
  await open.getByRole("button", { name: "Refund unused classes for Jamie Rivera" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Refunded $60.00 for 5 classes. The pack is closed." })).toBeVisible();
  await expect(page.getByRole("list", { name: "Closed class packs" })).toContainText("5 classes refunded");

  // A buyer pays for a pack online, then books and cancels from the pack's page.
  const phone = await browser.newContext({ ...info.project.use });
  const buyer = await phone.newPage();
  await buyer.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await buyer.goto(`/book-class/${slug}`);
  const offer = buyer.getByRole("list", { name: "Class packs" });
  await expect(offer).toContainText("5 classes for $60.00");
  await expectAccessible(buyer, "class page with packs");
  await fitsNarrow(buyer);
  await offer.getByRole("button", { name: "Buy 5-class pack" }).click();
  await buyer.getByLabel("Your name").fill("Riley Park");
  await buyer.getByLabel("Email").fill(`riley${uid()}@example.com`);
  await buyer.getByLabel("Card number").fill("4242 4242 4242 4242");
  await expectAccessible(buyer, "buy a class pack");
  await buyer.getByRole("button", { name: "Pay $60.00" }).click();
  await expect(buyer.getByRole("heading", { name: "Your class pack is ready" })).toBeVisible();
  await expectAccessible(buyer, "class pack bought");
  await buyer.getByRole("link", { name: "Open my class pack and book" }).click();
  await expect(buyer.getByRole("heading", { level: 1, name: /Your class pack at/ })).toBeVisible();
  await expect(buyer.getByRole("region", { name: "5-class pack" })).toContainText("5 classes left");
  await expectAccessible(buyer, "class pack page");
  await fitsNarrow(buyer);
  await buyer.getByRole("button", { name: /^Book Spin/ }).first().click();
  await expect(buyer.getByRole("status").filter({ hasText: "You're booked for Spin" })).toBeVisible();
  const mine = buyer.getByRole("list", { name: "Your upcoming classes" });
  await expect(mine).toContainText("Spin");
  await expect(buyer.getByRole("region", { name: "5-class pack" })).toContainText("4 classes left");
  await expectAccessible(buyer, "class pack page with a booking");
  await fitsNarrow(buyer);
  await mine.getByRole("button", { name: /^Cancel Spin/ }).click();
  await expect(buyer.getByRole("status").filter({ hasText: "The class is back in your pack: 5 classes left." })).toBeVisible();
  await phone.close();
});
