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
