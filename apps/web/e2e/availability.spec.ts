import { expect, test } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

const TUE = "2026-12-01";

test("working hours refuse a Saturday booking unless booked anyway; time off lists affected visits", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);

  // A weekly Tuesday client, booked before any hours are set.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: TUE, time: "10:00", weekly: true });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Set Monday to Friday, 9 to 5.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Working hours and time off" })).toBeVisible();
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) await page.getByRole("checkbox", { name: day }).check();
  await expectAccessible(page, "working hours");
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();

  // Saturday is refused, with a reason, and can be booked anyway on purpose.
  await bookAppointment(page, { client: "Morgan Lee", newClient: true, date: plusDays(TUE, 4), time: "10:00" });
  const refusal = page.getByRole("alert").filter({ hasText: "Outside available time." });
  await expect(refusal).toContainText("does not work on Saturdays");
  await expect(refusal).toBeInViewport();
  await expectAccessible(page, "outside hours");
  await refusal.getByRole("button", { name: "Book anyway" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Time off over two Tuesdays lists the weekly client's visits; nothing is cancelled.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  await page.getByLabel("First day off").fill(plusDays(TUE, 13));
  await page.getByLabel("Last day off").fill(plusDays(TUE, 22));
  await page.getByLabel("Note (optional)").fill("Vacation");
  await page.getByRole("button", { name: "Add time off" }).click();
  await expect(page.getByText("2 appointments fall during this time off.")).toBeVisible();
  await expectAccessible(page, "time off added");
  await page.getByRole("link", { name: /Jamie Rivera/ }).first().click();

  await expect(page.getByText(/is off: Vacation/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Jamie Rivera.*During time off/ })).toBeVisible();
  await expectAccessible(page, "schedule during time off");
});

test("working hours with a break: Monday 9:15 to 11:30, back at 2 until 6", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  await page.getByRole("checkbox", { name: "Monday" }).check();
  await page.getByRole("button", { name: "Add a break on Monday" }).click();
  // The day is split with an hour off in the middle; then the times are set.
  await expect(page.getByLabel("Monday end", { exact: true })).toHaveValue("12:30");
  await expect(page.getByLabel("Monday start 2", { exact: true })).toHaveValue("13:30");
  await page.getByLabel("Monday start", { exact: true }).fill("09:15");
  await page.getByLabel("Monday end", { exact: true }).fill("11:30");
  await page.getByLabel("Monday start 2", { exact: true }).fill("14:00");
  await page.getByLabel("Monday end 2", { exact: true }).fill("18:00");
  await expect(page.getByText("Break: 11:30 AM to 2:00 PM")).toBeVisible();
  // Another break can be added, and removing it joins the afternoon back together.
  await page.getByRole("button", { name: "Add a break on Monday" }).click();
  await expect(page.getByLabel("Monday start 3", { exact: true })).toBeVisible();
  await expectAccessible(page, "working hours with breaks");
  // No sideways scrolling on the narrowest phones.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.getByRole("button", { name: "Remove break 2 on Monday" }).click();
  await expect(page.getByLabel("Monday start 3", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();

  // Saved: both periods come back after a reload.
  await page.reload();
  await expect(page.getByLabel("Monday start", { exact: true })).toHaveValue("09:15");
  await expect(page.getByLabel("Monday end 2", { exact: true })).toHaveValue("18:00");

  // A visit over the break is refused and says when this person works.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: plusDays(TUE, -1), time: "12:00" });
  const refusal = page.getByRole("alert").filter({ hasText: "Outside available time." });
  await expect(refusal).toContainText(/works 9:15 AM\s*–\s*11:30 AM and 2:00 PM\s*–\s*6:00 PM on Mondays/);
  // After the break, it books.
  await page.getByLabel("Start time").fill("14:00");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
});
