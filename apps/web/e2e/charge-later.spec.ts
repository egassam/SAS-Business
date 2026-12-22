import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

/** Card, charge later (owner, 2026-12-20): when card payments are down. Fake data only. */

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
async function narrowAndLarge(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

async function addMassage(page: Page) {
  await page.getByText("Add something else").click();
  await page.getByLabel("Item name").fill("60-minute massage");
  await page.getByLabel("Item price").fill("90");
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(page.locator("dd.total")).toHaveText("$90.00");
}

test("a card that can't be charged now: finished with a reason, listed, sent a pay link, and paid another way at the next visit", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe");
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const send = async (method: "post" | "put", url: string, data: object) => {
    const r = await page.request[method](`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
  };
  // The pay link needs an address a phone can open; localhost never counts, so the test sets it.
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [businessId, new URL(page.url()).origin]);
  await db.end();
  await send("put", "/stripe", { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
  await send("post", "/clients", { name: "Jamie Rivera", email: "jamie.rivera@example.com" });
  await send("post", "/clients", { name: "Pat Doe" });

  // Checkout: always there as a way to pay, for a client who can get the pay link.
  await page.goto("/checkout");
  await addMassage(page);
  await page.getByRole("radio", { name: "Card, charge later" }).check();
  await expect(page.getByText("Choose the client first: a card to charge later is for a client.")).toBeVisible();
  await page.getByLabel("Client (optional)").selectOption({ label: "Pat Doe" });
  await expect(page.getByText("This client has no email or phone.")).toBeVisible();
  await page.getByLabel("Client (optional)").selectOption({ label: "Jamie Rivera" });
  await expect(page.getByText("waits on Cards to charge")).toBeVisible();
  await page.getByRole("button", { name: "Complete sale · $90.00" }).click();
  await expect(page.getByRole("alert")).toContainText("Say why the card can't be charged now.");
  await page.getByLabel("Why can't the card be charged now?").selectOption({ label: "Card payments are down" });
  await expectAccessible(page, "checkout, card to charge later");
  await narrowAndLarge(page);
  await page.getByRole("button", { name: "Complete sale · $90.00" }).click();

  // The receipt: still to charge, and no refund until it's paid.
  await expect(page.getByText("Card, charge later: still to charge")).toBeVisible();
  const receiptUrl = new URL(page.url()).pathname;
  await expect(page.getByText("The card for this sale is still to charge.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund" })).toHaveCount(0);

  // The home screen counts it; the list on Sales says who, why and who took it.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "1 card to charge, $90.00" })).toBeVisible();
  await page.getByRole("link", { name: "See cards to charge" }).click();
  const list = page.getByRole("region", { name: "Cards to charge" });
  await expect(list).toContainText("Jamie Rivera · $90.00");
  await expect(list).toContainText("Card payments are down, taken by Casey Therapist.");
  await expectAccessible(page, "sales, cards to charge");
  await narrowAndLarge(page);

  // A pay link to text (or scan).
  await list.getByRole("button", { name: "Copy pay link" }).click();
  await expect(list.getByLabel(/^Pay link for Jamie Rivera, receipt #\d+$/)).toHaveValue(/\/card\/[A-Za-z0-9_-]{30,}$/);
  await expect(list.getByRole("img", { name: "QR code to pay $90.00 by card" })).toBeVisible();
  await expectAccessible(page, "sales, pay link shown");

  // Their next visit: checkout shows it, and it's paid on the other card machine.
  await page.goto("/checkout");
  await page.getByLabel("Client (optional)").selectOption({ label: "Jamie Rivera" });
  const due = page.getByRole("region", { name: "Card to charge from an earlier visit" });
  await expect(due).toContainText("$90.00");
  await due.getByRole("button", { name: "Paid another way" }).click();
  await due.getByLabel("How was $90.00 paid?").selectOption({ label: "Card (other device)" });
  await expectAccessible(page, "checkout, card to charge from an earlier visit");
  await narrowAndLarge(page);
  await due.getByRole("button", { name: "Mark paid" }).click();
  await expect(due.getByText("Marked paid: $90.00 by Card (other device).")).toBeVisible();

  // Off the list and the home screen; the receipt says how it was paid.
  await page.goto("/sales");
  await expect(page.getByRole("region", { name: "Cards to charge" })).toHaveCount(0);
  await page.goto(receiptUrl);
  await expect(page.getByText(/Card, charge later: paid .* by Card \(other device\)/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund" })).toBeVisible();

  // Another one is never paid: written off (off the list, a line on the receipt), then put back.
  await send("post", "/sales", {
    clientId: (await (await page.request.get(`${base}/clients`)).json()).clients.find((c: { name: string }) => c.name === "Jamie Rivera").id,
    lines: [{ kind: "custom", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false }], payments: [{ method: "later", amountCents: 9000, laterReason: "card_service" }],
  });
  await page.goto("/sales");
  await list.getByRole("button", { name: /^Write off: Jamie Rivera/ }).click();
  const giveUp = list.getByRole("group", { name: /^Write off: Jamie Rivera/ });
  await expect(giveUp).toContainText("Give up on collecting $90.00?");
  await expectAccessible(page, "sales, write off a card");
  await narrowAndLarge(page);
  const receiptLink = await list.getByRole("link", { name: /receipt/i }).first().getAttribute("href");
  await giveUp.getByRole("button", { name: "Yes, write it off" }).click();
  await expect(page.getByText(/^Written off: \$90\.00\./)).toBeVisible();
  await page.goto(receiptLink!);
  await expect(page.getByText(/Card, charge later: never paid, written off/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund" })).toHaveCount(0);
  await expectAccessible(page, "receipt, written off");
  await page.getByRole("button", { name: "They paid after all: put it back" }).click();
  await expect(page.getByText("Card, charge later: still to charge")).toBeVisible();
});
