import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`));

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

/**
 * A stand-in for Stripe.js: a plain card number box. The fake token says the card type:
 * 4000 0566 5566 5556 is a debit card, 4000 0027 6000 3184 asks for the bank's check, others are credit.
 * Like the real Stripe.js, it refuses a token when the card form was told never to collect a billing
 * detail and the page doesn't pass it in (owner's first real test, 2026-12-08).
 */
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

test("sells a gift certificate online: Stripe settings, the buyer's page, the credit card surcharge for credit cards only", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe and test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);

  // Email (certificates bought online are emailed) and a booking page name.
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
  await page.goto("/online-booking");
  const slug = `gifts-${info.project.name}-${uid()}`;
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();

  // Connect Stripe and choose what's for sale.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Sell gift certificates online/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sell gift certificates online" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Sell gift certificates online" })).toBeDisabled();
  await expectAccessible(page, "online gift settings");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_wrong");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Stripe didn't accept that secret key" })).toBeVisible();
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();
  await expect(page.getByText(/Connected in test mode/)).toBeVisible();
  await page.getByLabel("Set amounts in dollars").fill("50, 75, 100");
  await page.getByRole("checkbox", { name: "Also let buyers type any amount" }).check();
  await page.getByRole("checkbox", { name: "Sell gift certificates online" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Gift certificates are on sale online." })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`/gift/${slug}$`) })).toBeVisible();
  await expectAccessible(page, "online gift settings, on sale");

  // The credit card surcharge: one setting for the business, with a start date (owner, 2026-12-11).
  await page.getByRole("link", { name: "Change it in Credit card surcharge" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Credit card surcharge" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "No surcharge is added." })).toBeVisible();
  await page.getByLabel("Surcharge on credit cards").selectOption({ label: "3% ($3.00 on $100)" });
  await expect(page.getByLabel("Starts on")).toHaveAccessibleDescription(/Visa and Mastercard need 30 days' notice/);
  // First a date ahead: customers are told, nothing is added yet.
  await page.getByLabel("Starts on").fill("2099-01-07");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. The surcharge starts Wednesday, January 7, 2099." })).toBeVisible();
  await expect(page.getByText("Starting January 7, 2099, a 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.")).toBeVisible();
  await expectAccessible(page, "credit card surcharge settings");
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });
  await page.getByRole("link", { name: "Print the sign" }).click();
  const sign = page.getByRole("region", { name: "Credit card surcharge" });
  await expect(sign).toContainText("Healing Hands Massage");
  await expect(sign).toContainText("Starting January 7, 2099, a 3% surcharge applies to credit card payments.");
  await expect(page.getByRole("button", { name: "Print" })).toBeEnabled();
  await expectAccessible(page, "surcharge sign");
  // It prints on one Letter page, with no blank second page.
  const pdf = (await page.pdf({ format: "Letter" })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page[^s]/g)?.length).toBe(1);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });
  // Then started: added from today.
  await page.getByRole("link", { name: "Back to Credit card surcharge" }).click();
  await page.getByLabel("Starts on").fill("2026-01-01");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. The surcharge is added from today." })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "A 3% surcharge is added to credit card payments." })).toBeVisible();

  // A buyer, not signed in, on their own phone or computer.
  const buyerContext = await browser.newContext({ ...info.project.use });
  const buyer = await buyerContext.newPage();
  await buyer.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await buyer.goto(`/book/${slug}`);
  await buyer.getByRole("link", { name: "Buy a gift certificate" }).click();
  await expect(buyer.getByRole("heading", { level: 1, name: "Gift certificates from Healing Hands Massage" })).toBeVisible();
  await expect(buyer.getByText(/A 3% surcharge applies to credit card payments\. There is no surcharge on debit cards or cash\. You'll see the total/)).toBeVisible();
  // The certificate is shown as the buyer fills it in.
  const preview = buyer.getByRole("region", { name: "How it will look" });
  await expect(preview).toContainText("$0.00");
  await buyer.getByRole("radio", { name: "$100.00" }).check();
  await expect(preview).toContainText("$100.00");
  await buyer.getByLabel("Their name").fill("Pat Morgan");
  const recipient = `pat.${info.project.name}.${uid()}@example.com`;
  const buyerEmail = `jamie.${info.project.name}.${uid()}@example.com`;
  await buyer.getByLabel("Their email").fill(recipient);
  await buyer.getByLabel("Message (optional)").fill("Happy birthday!");
  await buyer.getByRole("radio", { name: /Celebrate/ }).check();
  await buyer.getByLabel("Your name").fill("Jamie Rivera");
  await buyer.getByLabel("Your email").fill(buyerEmail);
  await expect(preview).toContainText("For Pat Morgan · From Jamie Rivera");
  await expect(preview).toContainText("“Happy birthday!”");
  await expect(preview).toContainText("Happy Birthday"); // the Celebrate design
  await expect(preview).toContainText("GFT-····-····-····");
  await buyer.getByLabel("Card number").fill("4242 4242 4242 4242");
  if (info.project.name === "phone" && process.env.GIFT_SCREENSHOT) await preview.screenshot({ path: process.env.GIFT_SCREENSHOT });
  await expectAccessible(buyer, "buy a gift certificate");
  await buyer.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(buyer)).toBeLessThanOrEqual(0);
  await buyer.setViewportSize(info.project.use.viewport ?? { width: 412, height: 839 });

  // A credit card: the fee is shown before paying.
  await buyer.getByRole("button", { name: "Review" }).click();
  const review = buyer.getByRole("region", { name: "Review and pay" });
  await expect(review).toContainText("Gift certificate for Pat Morgan$100.00");
  await expect(review).toContainText("Credit card surcharge (3%)$3.00");
  await expect(review).toContainText("Total$103.00");
  await expectAccessible(buyer, "gift review");

  // A debit card instead: no fee.
  await review.getByRole("button", { name: "Change something" }).click();
  await buyer.getByLabel("Card number").fill("4000 0566 5566 5556");
  await buyer.getByRole("button", { name: "Review" }).click();
  await expect(review).not.toContainText("surcharge");
  await expect(review).toContainText("Total$100.00");
  await review.getByRole("button", { name: "Change something" }).click();

  // Paid with a credit card that asks for the bank's check.
  await buyer.getByLabel("Card number").fill("4000 0027 6000 3184");
  await buyer.getByRole("button", { name: "Review" }).click();
  await review.getByRole("button", { name: "Pay $103.00" }).click();
  await expect(buyer.getByRole("heading", { name: "Thank you! Your gift certificate is paid." })).toBeVisible();
  await expect(buyer.getByText(`It was emailed to Pat Morgan. Your receipt was emailed to you at ${buyerEmail}.`)).toBeVisible();
  await expectAccessible(buyer, "gift paid");
  await expect.poll(() => mailTo(recipient).length, { timeout: 20_000 }).toBe(1);
  expect(mailTo(recipient)[0]).toContain("Hi Pat Morgan,");
  expect(mailTo(recipient)[0]).toMatch(/GFT-[A-Z0-9]{4}-/);
  await expect.poll(() => mailTo(buyerEmail).length, { timeout: 20_000 }).toBe(1);
  expect(mailTo(buyerEmail)[0]).toContain("Total paid: $103.00");
  await buyerContext.close();

  // The owner sees it.
  await page.goto("/gift-certificates");
  await expect(page.getByText("Pat Morgan").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Total" })).toContainText("$100.00");

  // The owner refunds the order in one step: the card through Stripe, and the certificate voided.
  await page.goto("/sales");
  await page.getByRole("link", { name: /\$103\.00/ }).click();
  await expect(page.getByRole("button", { name: "Refund", exact: true })).toHaveCount(0); // not by hand
  // A test purchase can be removed outright (the server checks with Stripe first); here, just kept.
  const testBuy = page.getByRole("region", { name: "Was this a test purchase?" });
  await testBuy.getByRole("button", { name: "Remove this test purchase" }).click();
  await expect(testBuy.getByRole("button", { name: /Yes, remove receipt #/ })).toBeVisible();
  await expectAccessible(page, "remove a test purchase");
  await testBuy.getByRole("button", { name: "Keep it" }).click();
  await page.getByRole("button", { name: "Refund this order" }).click();
  await expect(page.getByRole("heading", { name: "Refund this order?" })).toBeVisible();
  await expectAccessible(page, "refund online order");
  await page.getByRole("button", { name: "Refund $103.00" }).click();
  await expect(page.getByText("$103.00 refunded to the buyer's card through Stripe, and the gift certificate is void.")).toBeVisible();
  await expect(page.getByText("This online order was refunded through Stripe and its gift certificate is void.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund this order" })).toHaveCount(0);
  await expectAccessible(page, "online order refunded");
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});
