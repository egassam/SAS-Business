import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

// Client portal, part 2 (owner, 2026-12-13): pay what you owe, receipts, change your email. Fake data only.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mails = (to: string) =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`));
const codes = (to: string, subject: RegExp) => mails(to).map((m) => subject.exec(m)?.[1]).filter((c): c is string => !!c);

/** A stand-in for Stripe.js: a card number box (as in invoice-pay.spec.ts). */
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

test("client portal: pay a no-show fee and an invoice, see, download and email receipts, change the email address", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe and test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const ownerId = me.user.id as string;
  const api = async (method: "POST" | "PUT", url: string, data: object) => {
    const r = await page.request.fetch(`/api/businesses/${businessId}${url}`, { method, headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const slug = `pay-${info.project.name}-${uid()}`;
  const clientEmail = `jamie.${uid()}@example.com`;
  await api("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  await api("PUT", "/stripe", { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
  await api("PUT", "/booking/settings", { enabled: false, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
  await api("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", noShowFeeCents: 4000 });
  const jamie = (await api("POST", "/clients", { name: "Jamie Rivera", email: clientEmail })).id as string;
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const appt = (await api("POST", "/appointments", { staffUserId: ownerId, clientId: jamie, date: plusDays(today, -3), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).id;
  await api("POST", `/appointments/${appt}/no-show`, { date: plusDays(today, -3), noShow: true });
  const inv = (await api("POST", "/invoices", { clientId: jamie, invoiceDate: today, termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents: 12000 }] })).id;
  await api("POST", `/invoices/${inv}/send`, { how: "mark" });

  // The client signs in on their own phone or computer.
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(`/portal/${slug}`);
  await client.getByLabel("Email").fill(clientEmail);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect.poll(() => codes(clientEmail, /^Subject: (\d{6}) is your sign-in code/m).length, { timeout: 10_000 }).toBe(1);
  await client.getByLabel("6-digit code").fill(codes(clientEmail, /^Subject: (\d{6}) is your sign-in code/m)[0]!);
  await client.getByRole("button", { name: "Sign in" }).click();
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();

  // What they owe: the invoice and the no-show fee.
  const owed = client.getByRole("region", { name: "What you owe" });
  await expect(owed).toContainText("$120.00 · Invoice INV-");
  await expect(owed).toContainText("$40.00 · No-show fee");
  await expectAccessible(client, "portal: what you owe");
  await noHorizontalScroll(client);

  // Pay the fee by card, right here.
  await owed.getByRole("button", { name: "Pay $40.00 by card" }).click();
  await expect(owed.getByRole("heading", { name: "Pay $40.00 by card" })).toBeVisible();
  await owed.getByLabel("Card number").fill("4242 4242 4242 4242");
  await expectAccessible(client, "portal: pay a fee by card");
  await noHorizontalScroll(client);
  await owed.getByRole("button", { name: "Pay $40.00", exact: true }).click();
  await expect(owed.getByRole("status").filter({ hasText: "Your payment went through" })).toBeVisible();
  await expect(owed).not.toContainText("No-show fee");
  await expect.poll(() => mails(clientEmail).filter((m) => m.includes("Your receipt from Healing Hands Massage")).length, { timeout: 20_000 }).toBe(1);

  // The receipt: shown, printed, downloaded, emailed again.
  await owed.getByRole("button", { name: "View the receipt" }).click();
  const receipt = client.getByRole("article");
  await expect(receipt).toContainText("No-show fee");
  await expect(receipt).toContainText("Paid: Card");
  await expect(client.getByRole("heading", { name: "Healing Hands Massage", level: 2 })).toBeFocused();
  await expectAccessible(client, "portal: receipt");
  await noHorizontalScroll(client);
  const [download] = await Promise.all([client.waitForEvent("download"), client.getByRole("link", { name: "Download PDF" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^receipt-\d+\.pdf$/);
  await client.getByRole("button", { name: "Email me this receipt" }).click();
  await expect(client.getByRole("status").filter({ hasText: /^Sent to / })).toBeVisible();
  await expect.poll(() => mails(clientEmail).filter((m) => m.includes("Your receipt from Healing Hands Massage")).length, { timeout: 20_000 }).toBe(2);
  await client.getByRole("button", { name: "Back to your client portal" }).click();
  await expect(client.getByRole("region", { name: "Receipts" })).toContainText("$40.00");

  // Change the email address: a code to the new one; the old one is told.
  const newEmail = `jamie.new.${uid()}@example.com`;
  const email = client.getByRole("region", { name: "Your email address" });
  await email.getByRole("button", { name: "Change email address" }).click();
  await email.getByLabel("New email address").fill(newEmail);
  await email.getByRole("button", { name: "Email me a code" }).click();
  await expect(email.getByRole("status").filter({ hasText: "We sent a 6-digit code" })).toBeVisible();
  await expectAccessible(client, "portal: change email");
  await expect.poll(() => codes(newEmail, /^Subject: (\d{6}) is your code to confirm your email/m).length, { timeout: 10_000 }).toBe(1);
  await email.getByLabel("6-digit code").fill(codes(newEmail, /^Subject: (\d{6}) is your code to confirm your email/m)[0]!);
  await email.getByRole("button", { name: "Confirm new email" }).click();
  await expect(email.getByRole("status").filter({ hasText: `Your email address is now ${newEmail}.` })).toBeVisible();
  await expect.poll(() => mails(clientEmail).filter((m) => m.includes("was changed")).length, { timeout: 20_000 }).toBe(1);

  // The invoice opens its own pay page, with a way back.
  await owed.getByRole("button", { name: /^Pay \$120\.00/ }).click();
  await expect(client.getByRole("heading", { level: 1, name: "Pay Healing Hands Massage" })).toBeVisible();
  await client.getByLabel("Card number").fill("4242 4242 4242 4242");
  await client.getByRole("button", { name: "Pay $120.00" }).click();
  await expect(client.getByRole("heading", { name: "Thank you! Your payment went through." })).toBeVisible();
  await client.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();
  await expect(client.getByRole("region", { name: "What you owe" })).toHaveCount(0);
  if (process.env.SCREENSHOT_DIR) await client.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-portal-pay.png`, fullPage: true });
  await context.close();

  // The owner refunds the fee from its receipt: part, then the rest (owner, 2026-12-14).
  const list = await (await page.request.get(`/api/businesses/${businessId}/sales?from=${plusDays(today, -1)}&to=${plusDays(today, 1)}`)).json();
  const feeSale = (list.sales as Array<{ id: string; totalCents: number }>).find((x) => x.totalCents === 4000)!;
  await page.goto(`/sales/${feeSale.id}`);
  const portalCard = page.getByRole("region", { name: "Paid in the client portal" });
  await expect(portalCard).toContainText("$40.00 can still go back");
  await portalCard.getByRole("button", { name: "Refund to the client's card" }).click();
  await portalCard.getByLabel("Amount of the fee to refund").fill("15.00");
  await expect(portalCard.getByRole("status")).toContainText("$15.00 goes back to the card");
  await expectAccessible(page, "receipt: refund a portal payment");
  await noHorizontalScroll(page);
  await portalCard.getByRole("button", { name: "Refund $15.00" }).click();
  await expect(portalCard.getByRole("status").filter({ hasText: "$15.00 refunded to the client's card" })).toBeVisible();
  await expect(portalCard).toContainText("$25.00 can still go back");
  await portalCard.getByRole("button", { name: "Refund to the client's card" }).click();
  await portalCard.getByRole("button", { name: "Refund $25.00" }).click();
  await expect(portalCard.getByRole("status").filter({ hasText: "The fee is marked waived" })).toBeVisible();
  await expect.poll(() => mails(newEmail).filter((m) => m.includes("Your refund from Healing Hands Massage")).length, { timeout: 20_000 }).toBe(2);
});
