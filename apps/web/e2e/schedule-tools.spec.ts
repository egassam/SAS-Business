import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

// Dates around today in the business's time zone (Chicago), so a visit can be in the past.
const chicagoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const PAST = plusDays(chicagoToday, -7);
const NEXT = plusDays(chicagoToday, 7);

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function openVisit(page: Page, date: string) {
  await page.goto(`/schedule?date=${date}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ }).click();
  const dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("schedule: client page, call/text/email, no-shows, late cancellations and hours from a visit", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  // A fake client with a phone and email (the booking form only asks for a name).
  await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    await fetch(`/api/businesses/${me.businesses[0].id}/clients`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sas-request": "1" },
      body: JSON.stringify({ name: "Jamie Rivera", phone: "(555) 010-0123", email: "jamie@example.com" }),
    });
  });
  await bookAppointment(page, { client: "Jamie Rivera", date: PAST, time: "10:00", weekly: true, service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Quick links: every other part of the app is one tap from the schedule.
  const quick = page.getByRole("navigation", { name: "Quick links" });
  await expect(quick).toBeVisible();
  for (const name of ["Quick sale", "New sale", "Sales", "Clients", "Accounting", "Add expense", "Gift certificates", "Packages", "Hours and time off", "Online booking", "Email reminders", "Everything else"]) {
    await expect(quick.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await expectAccessible(page, "schedule with quick links");
  await noHorizontalScroll(page);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-quick-links.png`, fullPage: true });
  await quick.getByRole("link", { name: "Accounting", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Accounting" })).toBeVisible();
  await page.goBack();
  await quick.getByRole("link", { name: "Quick sale", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Quick sale" })).toBeVisible();
  await page.goBack();
  // Hiding them is remembered on this device.
  await page.getByText("Quick links", { exact: true }).click();
  await expect(quick).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toBeVisible(); // loaded
  await expect(page.getByRole("navigation", { name: "Quick links" })).toBeHidden();
  await page.getByText("Quick links", { exact: true }).click();
  await expect(quick).toBeVisible();

  // Hours and time off are one tap from the schedule.
  await quick.getByRole("link", { name: "Hours and time off" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Working hours and time off" })).toBeVisible();

  // The visit shows the client's page link and call, text and email buttons.
  let dialog = await openVisit(page, PAST);
  await expect(dialog.getByRole("link", { name: "Client page" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: /^Call/ })).toHaveAttribute("href", "tel:5550100123");
  await expect(dialog.getByRole("link", { name: /^Text/ })).toHaveAttribute("href", "sms:5550100123");
  await expect(dialog.getByRole("link", { name: /^Email/ })).toHaveAttribute("href", "mailto:jamie@example.com");
  await expect(dialog).toContainText("(555) 010-0123 · jamie@example.com");
  await expectAccessible(page, "visit with client contact");
  await noHorizontalScroll(page);

  // Mark a past visit as a no-show; it stays on the schedule, marked.
  await dialog.getByRole("button", { name: "Mark as no-show" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked as a no-show." })).toBeVisible();
  await expect(page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera.*No-show/ })).toBeVisible();
  dialog = await openVisit(page, PAST);
  await expect(dialog.getByRole("button", { name: "Undo no-show" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Future visits cannot be no-shows yet; cancel one as a late cancellation.
  dialog = await openVisit(page, NEXT);
  await expect(dialog.getByRole("button", { name: "Mark as no-show" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel this visit" }).click();
  await dialog.getByLabel(/Late cancellation/).check();
  await expectAccessible(page, "cancel as a late cancellation");
  await dialog.getByRole("button", { name: /Cancel visit on/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "recorded as a late cancellation" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(0);

  // The client page (opened from the visit) shows both.
  dialog = await openVisit(page, PAST);
  await dialog.getByRole("link", { name: "Client page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Jamie Rivera" })).toBeVisible();
  const attendance = page.getByRole("region", { name: "No-shows and late cancellations" });
  await expect(attendance).toContainText("No-shows: 1");
  await expect(attendance).toContainText("Late cancellations: 1");
  await expectAccessible(page, "client page with no-shows");
  await noHorizontalScroll(page);
});
