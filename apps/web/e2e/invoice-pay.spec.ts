import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`));
const plain = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");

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

test("invoices paid by card: the emailed link, the client's pay page, and a refund through Stripe", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe and test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);

  await page.goto("/email");
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("test-password");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  // Before Stripe is connected, Pay by card can't be turned on.
  await page.goto("/invoices");
  await page.getByRole("heading", { name: "Invoice settings" }).click();
  await expect(page.getByRole("checkbox", { name: /Pay by card/ })).toBeDisabled();

  // Links in emails need an address clients can open; localhost never counts, so the test sets it.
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

  await page.goto("/invoices");
  await page.getByRole("heading", { name: "Invoice settings" }).click();
  await expect(page.getByRole("checkbox", { name: /Pay by card/ })).toBeChecked();
  await expect(page.getByText(/No card fee is added to invoices\./)).toBeVisible();
  await expectAccessible(page, "invoice settings with pay by card");

  const billing = `billing.${info.project.name}.${uid()}@lakeside.example`;
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Lakeside Senior Center");
  await page.getByLabel("Email (optional)").fill(billing);
  await page.getByRole("button", { name: /^Add / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Lakeside Senior Center was added." })).toBeVisible();

  await page.goto("/invoices/new");
  await page.getByLabel("Client or organization").selectOption({ label: "Lakeside Senior Center" });
  await page.getByLabel("Service, line 1").selectOption({ label: "Something else (type it)" });
  await page.getByLabel("What it was, line 1").fill("Chair massage, monthly event");
  await page.getByLabel("Rate in dollars, line 1").fill("300");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Draft invoice" })).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Send by email" }).click();
  await expect(page.getByRole("status").filter({ hasText: `was emailed to ${billing}` })).toBeVisible();
  const invoiceUrl = page.url();

  // The owner can also get the link to text it.
  const linkBox = page.getByRole("region", { name: "Pay by card link" });
  await linkBox.getByRole("button", { name: "Show the link" }).click();
  await expect(linkBox.getByLabel("The client's pay link")).toHaveValue(/\/pay\/[A-Za-z0-9_-]{20,}$/);
  await expectAccessible(page, "invoice with pay link");

  // The email has the same link.
  await expect.poll(() => mailTo(billing).length, { timeout: 20_000 }).toBe(1);
  const mail = plain(mailTo(billing)[0]!);
  expect(mail).toContain("Pay $300.00 by card");
  const path = mail.match(/https?:\/\/[^/\s"]+(\/pay\/[A-Za-z0-9_-]+)/)![1]!;
  expect(path).toBe(new URL(await linkBox.getByLabel("The client's pay link").inputValue()).pathname);

  // The client, not signed in, on their own phone or computer.
  const clientCtx = await browser.newContext({ ...info.project.use });
  const client = await clientCtx.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(path);
  await expect(client.getByRole("heading", { level: 1, name: "Pay Healing Hands Massage" })).toBeVisible();
  const owed = client.getByRole("region", { name: /^Invoice INV-/ });
  await expect(owed).toContainText("$300.00");
  await expect(client.locator("main")).not.toContainText("Lakeside");
  await expect(client.locator("main")).not.toContainText("Chair massage");
  await client.getByLabel("Card number").fill("4000 0027 6000 3184");
  await expectAccessible(client, "pay an invoice");
  await client.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });
  await client.getByRole("button", { name: "Pay $300.00" }).click();
  await expect(client.getByRole("heading", { name: "Thank you! Your payment went through." })).toBeVisible();
  await expect(client.getByText(/It's paid in full/)).toBeVisible();
  await expectAccessible(client, "invoice paid");
  // Opening the link again says it's paid.
  await client.goto(path);
  await expect(client.getByText("This invoice is paid. Thank you!")).toBeVisible();
  await expect(client.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  await clientCtx.close();
  await expect.poll(() => mailTo(billing).filter((m) => m.includes("Payment received")).length, { timeout: 20_000 }).toBe(1);

  // The owner sees the payment and can refund it through Stripe.
  await page.goto(invoiceUrl);
  const payments = page.getByRole("region", { name: "Payments" });
  await expect(payments).toContainText("Card online (Stripe)");
  await expect(payments.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
  await payments.getByRole("button", { name: /Refund through Stripe/ }).click();
  await expect(payments).toContainText("Give $300.00 back to the client's card through Stripe?");
  await expectAccessible(page, "refund an invoice card payment");
  await payments.getByRole("button", { name: /Yes, refund/ }).click();
  await expect(payments).toContainText("Refunded");
  await expect(payments.getByRole("button", { name: /Refund through Stripe/ })).toHaveCount(0);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});
