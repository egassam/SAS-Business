import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

/** A stand-in for Stripe.js: a card number box; 4000 0027 6000 3184 asks for the bank's check. */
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
      if (!options.wallets || options.wallets.link !== "never") return Promise.resolve({ error: { message: "Link should be off: no client email or phone goes to Stripe." } });
      var n = document.getElementById("fake-card").value.replace(/\\s/g, "");
      var kind = n === "4000002760003184" ? "credit3ds" : "credit";
      return Promise.resolve({ confirmationToken: { id: "ctoken_" + kind + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;

test("card payments by QR code at checkout: the client pays on their phone, then a refund to the card", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(150_000);
  await massagePractice(page);

  // The QR code needs an address a phone can open; localhost never counts, so the test sets it.
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [me.businesses[0].id, new URL(page.url()).origin]);
  await db.end();

  // Without Stripe there's no card choice at checkout.
  await page.goto("/checkout");
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Card (QR code)" })).toHaveCount(0);

  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();

  await page.goto("/checkout");
  await page.getByText("Add something else").click();
  await page.getByLabel("Item name").fill("60-minute massage");
  await page.getByLabel("Item price").fill("90");
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(page.locator("dd.total")).toHaveText("$90.00");
  await page.getByRole("radio", { name: "Card (QR code)" }).check();
  // Completing before the client pays says why.
  await page.getByRole("button", { name: "Complete sale · $90.00" }).click();
  await expect(page.getByRole("alert")).toContainText("The card payment isn't finished");

  const made = page.waitForResponse((r) => r.url().endsWith("/card-requests") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Show the QR code for $90.00" }).click();
  const url = (await (await made).json()).url as string;
  await expect(page.getByRole("img", { name: "QR code to pay $90.00 by card" })).toBeVisible();
  await expect(page.getByText("Waiting for the client to pay…")).toBeVisible();
  await expectAccessible(page, "checkout card QR code");
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // The client scans it with their own phone.
  const phone = await browser.newContext({ ...info.project.use });
  const client = await phone.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(new URL(url).pathname);
  await expect(client.getByRole("heading", { level: 1, name: "Pay Healing Hands Massage" })).toBeVisible();
  await expect(client.getByRole("region", { name: "Amount" })).toContainText("$90.00");
  await expect(client.locator("main")).not.toContainText("massage");
  await client.getByLabel("Card number").fill("4000 0027 6000 3184");
  await expectAccessible(client, "pay by card from a QR code");
  await client.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });
  await client.getByRole("button", { name: "Pay $90.00" }).click();
  await expect(client.getByRole("heading", { name: "Thank you! Your payment went through." })).toBeVisible();
  await expectAccessible(client, "paid by card from a QR code");
  await phone.close();

  // Checkout sees it by itself.
  await expect(page.getByText("$90.00 paid by card. Choose Complete sale.")).toBeVisible({ timeout: 15_000 });
  await expectAccessible(page, "checkout card paid");
  await page.getByRole("button", { name: "Complete sale · $90.00" }).click();
  await expect(page.getByText("Sale complete.")).toBeVisible();
  await expect(page.getByText("Card online (Stripe)").first()).toBeVisible();

  // A partial refund goes back to the card through Stripe.
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  await page.getByRole("radio", { name: "Back to the card through Stripe (up to $90.00)" }).check();
  await page.getByLabel("Refund amount in dollars").fill("20");
  await expectAccessible(page, "refund to the card");
  await page.getByRole("button", { name: "Refund to the card" }).click();
  await expect(page.getByText("$20.00 refunded to the client's card through Stripe.")).toBeVisible();
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Back to the card through Stripe (up to $70.00)" })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("credit card surcharge at QR checkout: shown before paying, then its own line on the sale", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [me.businesses[0].id, new URL(page.url()).origin]);
  await db.end();
  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();

  // From More: 3%, started already.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Credit card surcharge/ }).click();
  await page.getByLabel("Surcharge on credit cards").selectOption({ label: "3% ($3.00 on $100)" });
  await page.getByLabel("Starts on").fill("2026-01-01");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. The surcharge is added from today." })).toBeVisible();

  // Invoice settings tell the owner the surcharge covers invoice card payments too.
  await page.goto("/invoices");
  await page.getByRole("heading", { name: "Invoice settings" }).click();
  await expect(page.getByText(/Your 3% credit card surcharge is added to card payments on invoices\. There is none on debit cards\./)).toBeVisible();

  await page.goto("/checkout");
  await page.getByText("Add something else").click();
  await page.getByLabel("Item name").fill("60-minute massage");
  await page.getByLabel("Item price").fill("90");
  await page.getByRole("button", { name: "Add item" }).click();
  await page.getByRole("radio", { name: "Card (QR code)" }).check();
  const made = page.waitForResponse((r) => r.url().endsWith("/card-requests") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Show the QR code for $90.00" }).click();
  const url = (await (await made).json()).url as string;

  // The client: told first, then the total for their card before Pay.
  const phone = await browser.newContext({ ...info.project.use });
  const client = await phone.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(new URL(url).pathname);
  await expect(client.getByText("A 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash. You'll see the total before you pay.")).toBeVisible();
  await client.getByLabel("Card number").fill("4242 4242 4242 4242");
  await client.getByRole("button", { name: "Review" }).click();
  const review = client.getByRole("region", { name: "Review and pay" });
  await expect(review).toContainText("Amount for Healing Hands Massage$90.00");
  await expect(review).toContainText("Credit card surcharge (3%)$2.70");
  await expect(review).toContainText("Total$92.70");
  await expectAccessible(client, "QR card review with surcharge");
  await client.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });
  await review.getByRole("button", { name: "Pay $92.70" }).click();
  await expect(client.getByText("$92.70 was paid by card. You can close this page.")).toBeVisible();
  await phone.close();

  // Checkout: the surcharge is its own line and in the total.
  await expect(page.getByText("$92.70 paid by credit card, including the credit card surcharge (3%) of $2.70. Choose Complete sale.")).toBeVisible({ timeout: 15_000 });
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText("Credit card surcharge (3%)$2.70");
  await expectAccessible(page, "checkout with surcharge");
  await page.getByRole("button", { name: "Complete sale · $92.70" }).click();
  await expect(page.getByText("Sale complete.")).toBeVisible();
  await expect(page.getByText("Credit card surcharge (3%)").first()).toBeVisible();
  await expectAccessible(page, "receipt with surcharge");
});
