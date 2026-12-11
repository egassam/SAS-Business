import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

const chicagoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const YESTERDAY = plusDays(chicagoToday, -1);

/** A fake client with a visit yesterday, through the API. */
async function seed(page: Page) {
  return page.evaluate(
    async ({ yesterday }) => {
      const me = await (await fetch("/api/auth/me")).json();
      const b = me.businesses[0].id;
      const post = (url: string, body: object) =>
        fetch(`/api/businesses/${b}${url}`, { method: "POST", headers: { "content-type": "application/json", "x-sas-request": "1" }, body: JSON.stringify(body) }).then((r) => r.json());
      const service = await post("/services", { name: "Office chair massage", durationMinutes: 60, priceCents: 9000 });
      const client = await post("/clients", { name: "Lakeside Senior Center" });
      await post("/appointments", { staffUserId: me.user.id, clientId: client.id, serviceId: service.id, date: yesterday, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
      return client.id as string;
    },
    { yesterday: YESTERDAY },
  );
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function openVisit(page: Page) {
  await page.goto(`/schedule?date=${YESTERDAY}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Lakeside Senior Center/ }).click();
  const dialog = page.getByRole("dialog", { name: "Lakeside Senior Center" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("monthly billing: a client's visits wait for one invoice instead of showing unpaid", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const clientId = await seed(page);

  // Before: the visit needs checking out.
  let dialog = await openVisit(page);
  await expect(dialog.getByRole("link", { name: "Check out" })).toBeVisible();

  // Turn on monthly billing on the client page.
  await page.goto(`/clients/${clientId}`);
  const section = page.getByRole("region", { name: "Monthly billing" });
  await section.getByRole("checkbox", { name: /Bill Lakeside Senior Center monthly/ }).check();
  await expect(section.getByRole("status")).toContainText("Lakeside Senior Center is billed monthly");
  await expect(section).toContainText("1 visit waiting to be billed ($90.00 before tax).");
  await expectAccessible(page, "client monthly billing");

  // The schedule shows it as billed monthly, with no checkout needed.
  dialog = await openVisit(page);
  await expect(dialog).toContainText("Billed monthly: this visit goes on next month's invoice. No checkout needed.");
  await expect(dialog.getByRole("link", { name: "Check out", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Check out anyway" })).toBeVisible();
  await expectAccessible(page, "visit billed monthly");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /Lakeside Senior Center.*Bill monthly/ })).toBeVisible();

  // Make the invoice now: a draft with the visit on it.
  await page.goto(`/clients/${clientId}`);
  await page.getByRole("button", { name: "Make the invoice now" }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Office chair massage").first()).toBeVisible();

  // Editing the draft and saving keeps the visit on it.
  await page.getByRole("link", { name: "Change", exact: true }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}\?saved=1$/);

  dialog = await openVisit(page);
  await expect(dialog).toContainText("On an invoice, waiting for payment.");
  await expect(dialog.getByRole("link", { name: "View invoice" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Check out/ })).toHaveCount(0);
  await expectAccessible(page, "visit on an invoice");

  // The client page lists the draft to send; small screens and large text still fit.
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByRole("list", { name: "Draft invoices to send" }).getByRole("link")).toContainText("$90.00");
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});
