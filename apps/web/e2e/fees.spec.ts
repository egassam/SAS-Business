import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

const chicagoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const YESTERDAY = plusDays(chicagoToday, -1);
const TOMORROW = plusDays(chicagoToday, 1);

/** A fake client and two visits (yesterday and tomorrow), through the API. */
async function seed(page: Page) {
  return page.evaluate(
    async ({ yesterday, tomorrow }) => {
      const me = await (await fetch("/api/auth/me")).json();
      const b = me.businesses[0].id;
      const post = (url: string, body: object) =>
        fetch(`/api/businesses/${b}${url}`, { method: "POST", headers: { "content-type": "application/json", "x-sas-request": "1" }, body: JSON.stringify(body) }).then((r) => r.json());
      const client = await post("/clients", { name: "Jamie Rivera" });
      for (const date of [yesterday, tomorrow]) {
        await post("/appointments", { staffUserId: me.user.id, clientId: client.id, date, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
      }
      return client.id as string;
    },
    { yesterday: YESTERDAY, tomorrow: TOMORROW },
  );
}

async function openVisit(page: Page, date: string) {
  await page.goto(`/schedule?date=${date}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ }).click();
  const dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("no-show and late-cancel fees: settings, marking, charging at checkout, waiving", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const clientId = await seed(page);

  // Owner settings.
  await page.goto("/payments");
  await page.getByLabel("No-show fee ($)").fill("40");
  await page.getByLabel("Late-cancel fee ($)").fill("25");
  await page.getByLabel("Cancellations count as late within (hours)").fill("48");
  await page.getByLabel("Anything else for your cancellation policy (optional)").fill("Emergencies are always excused.");
  // The policy clients will see, written as the owner types.
  const policy = page.getByRole("region", { name: "Cancellation policy" });
  await expect(policy).toContainText("Cancelling with 48 hours' notice or less has a $25.00 fee.");
  await expect(policy).toContainText("Missing your appointment without notice has a $40.00 fee.");
  await expect(policy).toContainText("Emergencies are always excused.");
  await page.getByRole("button", { name: "Save payment settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment settings saved." })).toBeVisible();
  await expectAccessible(page, "payment settings with fees");

  // Yesterday's visit: a no-show, with the fee.
  let dialog = await openVisit(page, YESTERDAY);
  await dialog.getByRole("button", { name: "Mark as no-show" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Charge the $40.00 no-show fee" })).toBeChecked();
  await expectAccessible(page, "no-show with fee");
  await dialog.getByRole("button", { name: "Mark as no-show" }).last().click();
  await expect(page.getByRole("status").filter({ hasText: "Marked as a no-show. $40.00 fee owed." })).toBeVisible();

  // While the fee is owed, the client can't be booked again.
  await page.goto("/schedule/new");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Jamie Rivera" });
  await page.getByLabel("Date").fill(plusDays(chicagoToday, 3));
  await page.getByLabel("Start time").fill("14:00");
  await page.getByRole("button", { name: "Book appointment" }).click();
  const owed = page.getByRole("alert").filter({ hasText: "unpaid no-show or late-cancel charge" });
  await expect(owed).toBeVisible();
  await expect(owed.getByRole("link", { name: "Open their page" })).toHaveAttribute("href", `/clients/${clientId}`);
  await expectAccessible(page, "new appointment refused while a fee is owed");
  // Staff can book anyway (for example a medical reason); the fee stays owed.
  await owed.getByRole("button", { name: "Book anyway" }).click();
  await expect(page).toHaveURL(/\/schedule\?date=/);

  // Charge it from the visit.
  dialog = await openVisit(page, YESTERDAY);
  await expect(dialog).toContainText("No-show fee owed: $40.00");
  await dialog.getByRole("link", { name: "Charge the fee" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  const items = page.getByRole("list", { name: "Items in this sale" });
  await expect(items).toContainText("No-show fee");
  await expect(page.getByLabel(/^Price for No-show fee/)).toHaveAttribute("readonly", "");
  await expectAccessible(page, "checkout with a fee");
  await page.getByRole("button", { name: "Complete sale · $40.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt #/ })).toBeVisible();
  await expect(page.getByText(/No-show fee/).first()).toBeVisible();

  // Tomorrow's visit: cancelling within 48 hours is late by default, with the fee.
  dialog = await openVisit(page, TOMORROW);
  await dialog.getByRole("button", { name: "Cancel this visit" }).click();
  await expect(dialog.getByRole("checkbox", { name: /Late cancellation/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Charge the $25.00 late-cancel fee" })).toBeChecked();
  await dialog.getByRole("button", { name: /Cancel visit on/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Late-cancel fee of $25.00 owed." })).toBeVisible();

  // The client page shows both: the paid one and the owed one, which is waived here.
  await page.goto(`/clients/${clientId}`);
  const feeList = page.getByRole("list", { name: "Fees" });
  await expect(feeList).toContainText("No-show fee");
  await expect(feeList).toContainText("Paid");
  await expect(feeList).toContainText("Owed");
  await expectAccessible(page, "client page with fees");
  await feeList.getByRole("button", { name: /Waive/ }).click();
  await expect(feeList).not.toContainText("Owed");
  await expect(feeList).toContainText("Waived");

  // A late cancellation can cost the full price of the visit instead of a set fee.
  await page.goto("/payments");
  await page.getByRole("group", { name: "A late cancellation costs" }).getByRole("radio", { name: /The full price/ }).check();
  await expect(page.getByLabel("Late-cancel fee ($)")).toHaveCount(0);
  await page.getByRole("group", { name: "A no-show costs" }).getByRole("radio", { name: /The full price/ }).check();
  await expect(page.getByLabel("No-show fee ($)")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Cancellation policy" })).toContainText("Missing your appointment without notice is charged the full price of your appointment.");
  await expect(page.getByRole("region", { name: "Cancellation policy" })).toContainText("charged the full price of your appointment, unless the time can be filled by another client");
  await expectAccessible(page, "payment settings, full price for late cancellations");
  await page.getByRole("button", { name: "Save payment settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payment settings saved." })).toBeVisible();

  // Profit and loss counts the fee as income.
  await page.goto("/accounting/reports/profit-loss");
  await expect(page.getByRole("row", { name: /No-show and late-cancel fees/ })).toContainText("$40.00");
});
