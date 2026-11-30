import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

const FIRST = "2026-12-01"; // a Tuesday

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function snap(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${dir}/${info.project.name}-${name}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("calendar: day and week time grids, month view, visit details, tap a time to book", async ({ page }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: FIRST, time: "10:00", weekly: true, service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Morgan Lee", newClient: true, date: FIRST, time: "13:30", service: "90-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Alex Kim", newClient: true, date: "2026-12-03", time: "09:00", service: "30-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Day: visits are blocks on an hour grid, sized by length.
  await page.getByLabel("Go to date").fill(FIRST);
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Tuesday, December 1, 2026" })).toBeVisible();
  const jamie = page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ });
  const morgan = page.getByRole("button", { name: /1:30 PM – 3:00 PM\s*Morgan Lee/ });
  const jb = (await jamie.boundingBox())!;
  const mb = (await morgan.boundingBox())!;
  expect(mb.y).toBeGreaterThan(jb.y + jb.height);
  expect(mb.height).toBeGreaterThan(jb.height * 1.3); // 90 minutes is taller than 60
  await expectAccessible(page, "calendar day");
  await noHorizontalScroll(page);
  await snap(page, info, "calendar-day");

  // Visit details open in a dialog; Escape closes it and returns focus.
  await jamie.click();
  const dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Check out" })).toBeVisible();
  await expectAccessible(page, "visit dialog");
  await snap(page, info, "calendar-visit");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(jamie).toBeFocused();

  // Week: seven columns; the day headers open a day.
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "November 29 – December 5, 2026" }).or(page.getByRole("heading", { level: 2, name: "Nov 29 – Dec 5, 2026" }))).toBeVisible();
  await expect(page.getByRole("group", { name: "Thursday, December 3, 2026" }).getByRole("button", { name: /Alex Kim/ })).toBeVisible();
  await expect(page.getByRole("group", { name: "Tuesday, December 1, 2026" }).getByRole("button")).toHaveCount(2);
  await expectAccessible(page, "calendar week");
  await noHorizontalScroll(page);
  await snap(page, info, "calendar-week");
  await page.getByRole("button", { name: /Thursday, December 3, 2026\. Open day/ }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Thursday, December 3, 2026" })).toBeVisible();

  // Month: a grid of days with counts; the weekly visit shows every Tuesday.
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "December 2026" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tuesday, December 1, 2026, 2 appointments" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tuesday, December 29, 2026, 1 appointment" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Wednesday, December 2, 2026, no appointments" })).toBeVisible();
  await expectAccessible(page, "calendar month");
  await noHorizontalScroll(page);
  await snap(page, info, "calendar-month");
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "January 2027" })).toBeVisible();
  await page.getByRole("button", { name: "Previous month" }).click();
  await page.getByRole("button", { name: "Tuesday, December 8, 2026, 1 appointment" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Tuesday, December 8, 2026" })).toBeVisible();

  // Tapping an empty time opens a new appointment at that time.
  const col = page.getByRole("group", { name: "Tuesday, December 8, 2026" });
  const width = (await col.boundingBox())!.width;
  const hourPx = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 3);
  await col.click({ position: { x: width / 2, y: (15 - 8) * hourPx + 4 } });
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue("2026-12-08");
  await expect(page.getByLabel("Start time")).toHaveValue("15:00");
});
