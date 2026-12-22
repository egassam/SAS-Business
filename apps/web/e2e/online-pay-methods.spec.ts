import { expect, test } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// Fake data only. Bank account (ACH) and Cash App Pay besides cards (owner, 2026-12-22: "Build ach and cash app").

/** A stand-in for Stripe.js whose form offers the kinds the page asks for; an account number starting 000 is a bank account. */
const FAKE_STRIPE_JS = `
window.Stripe = function () {
  var kinds = ["card"];
  return {
    elements: function (o) {
      kinds = (o && o.paymentMethodTypes) || ["card"];
      return {
        create: function () {
          var el = {
            handler: null,
            on: function (_e, h) { el.handler = h; },
            mount: function (target) {
              target.innerHTML = '<p id="fake-kinds">Offered: ' + kinds.join(", ") + '</p><div class="field"><label for="fake-card">Card or account number</label><input id="fake-card" inputmode="numeric" autocomplete="off"></div>';
              target.querySelector("input").addEventListener("input", function (e) {
                if (el.handler) el.handler({ complete: e.target.value.replace(/\\s/g, "").length >= 12 });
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
      var n = document.getElementById("fake-card").value.replace(/\\s/g, "");
      var kind = n.indexOf("000") === 0 ? "bank" : "debit";
      return Promise.resolve({ confirmationToken: { id: "ctoken_" + kind + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;

test("bank account and Cash App Pay: turned on in Payments, offered on the pay page, and a bank payment shows as pending", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(120_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;

  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();

  // More, Payments: both off until checked.
  await page.goto("/payments");
  const ways = page.getByRole("group", { name: "Ways clients can pay online" });
  await expect(ways.getByRole("checkbox", { name: /Bank account \(ACH\)/ })).not.toBeChecked();
  await expect(ways.getByRole("checkbox", { name: /Cash App Pay/ })).not.toBeChecked();
  await expect(ways).toContainText("Turn each of these on in your Stripe account too");
  await ways.getByRole("checkbox", { name: /Bank account \(ACH\)/ }).check();
  await ways.getByRole("checkbox", { name: /Cash App Pay/ }).check();
  await expectAccessible(page, "payments with bank and Cash App");
  await page.getByRole("button", { name: "Save payment settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: /saved/i })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Bank account \(ACH\)/ })).toBeChecked();

  // An invoice for a client to pay.
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();
  await page.goto("/invoices/new");
  await page.getByLabel("Client or organization").selectOption({ label: "Lakeside Senior Center" });
  await page.getByLabel("Service, line 1").selectOption({ label: "Something else (type it)" });
  await page.getByLabel("What it was, line 1").fill("Chair massage, monthly event");
  await page.getByLabel("Rate in dollars, line 1").fill("120");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  const invoiceUrl = page.url();
  const invoiceId = new URL(invoiceUrl).pathname.split("/").at(-1)!;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  try {
    // Marked as sent (no mail account here); the pay link comes from the API.
    const sent = await page.request.post(`/api/businesses/${businessId}/invoices/${invoiceId}/send`, { headers: { "x-sas-request": "1" }, data: { how: "mark" } });
    expect(sent.status(), await sent.text()).toBe(200);
    await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [businessId, new URL(page.url()).origin]);
    const link = await (await page.request.get(`/api/businesses/${businessId}/invoices/${invoiceId}/pay-link`)).json();
    const path = new URL(link.url).pathname;

    const clientCtx = await browser.newContext({ ...info.project.use });
    const client = await clientCtx.newPage();
    await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
    await client.goto(path);
    await expect(client.getByRole("heading", { name: "How to pay" })).toBeVisible();
    await expect(client.locator("#fake-kinds")).toHaveText("Offered: card, us_bank_account, cashapp");
    await expect(client.getByText(/A bank payment takes 3 to 5 business days to clear/)).toBeVisible();
    await client.getByLabel("Card or account number").fill("000123456789");
    await expectAccessible(client, "pay an invoice: card, bank or Cash App");
    await client.getByRole("button", { name: "Pay $120.00" }).click();
    await expect(client.getByRole("heading", { name: "Bank payment pending" })).toBeVisible();
    await expect(client.getByText(/counts as paid once it clears/)).toBeVisible();
    await expectAccessible(client, "bank payment pending");
    // Opening the link again: still owed, pending, and no second payment.
    await client.goto(path);
    await expect(client.getByText(/Bank payment pending: \$120\.00/)).toBeVisible();
    await expect(client.getByRole("button", { name: /^Pay / })).toHaveCount(0);
    await clientCtx.close();

    // The owner sees it pending on the invoice.
    await page.goto(invoiceUrl);
    await expect(page.getByText("Bank payment pending: $120.00")).toBeVisible();
    await expectAccessible(page, "invoice with a bank payment pending");
  } finally {
    await db.end();
  }
});
