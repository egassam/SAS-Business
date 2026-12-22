import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(overflow, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("time clock: turn it on, clock in and out with a break, fix a shift, see the hours", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Time clock/ }).click();
  await expect(page.getByText("Nobody uses the time clock yet.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Casey Therapist" }).check();
  await expect(page.getByRole("status").filter({ hasText: "The time clock is on for Casey Therapist." })).toBeVisible();

  // From the home screen.
  await page.goto("/");
  const card = page.getByRole("region", { name: "Time clock" });
  await card.getByRole("button", { name: "Clock in" }).click();
  await expect(card.getByRole("status")).toContainText("You're clocked in.");
  await expect(card.getByRole("heading")).toBeFocused();
  await card.getByRole("button", { name: "Start unpaid break" }).click();
  await expect(card.getByText(/^On an unpaid break since/)).toBeVisible();
  await check(page, "home with the time clock");
  await card.getByRole("button", { name: "End break" }).click();
  await card.getByRole("link", { name: "Your hours" }).click();
  await expect(page.getByText(/\(clocked in\)/)).toBeVisible();
  await page.getByRole("button", { name: "Clock out" }).click();
  await expect(page.getByText("You're not clocked in.")).toBeVisible();

  // A shift someone forgot, two days ago (the range is widened so it always shows).
  const day = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
  await page.getByLabel("From", { exact: true }).fill(new Date(Date.now() - 5 * 86400_000).toISOString().slice(0, 10));
  await page.getByRole("button", { name: "Add a shift for Casey Therapist" }).click();
  const form = page.getByRole("form", { name: "Add a shift for Casey Therapist" });
  await form.getByRole("button", { name: "Save shift" }).click();
  await expect(form.getByRole("alert")).toContainText("Fill in the date");
  await form.getByLabel("Date").fill(day);
  await form.getByLabel("Started").fill("09:00");
  await form.getByLabel("Finished").fill("17:00");
  await form.getByLabel("Unpaid break, in minutes").fill("30");
  await check(page, "add a shift");
  await form.getByRole("button", { name: "Save shift" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Shift added." })).toBeVisible();
  const person = page.getByRole("region", { name: "Casey Therapist" });
  await expect(person).toContainText("7 h 30 min");
  await expect(person).toContainText("Entered or corrected by hand");
  await check(page, "time clock hours");
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download for payroll (CSV)" }).click();
  expect((await file).suggestedFilename()).toMatch(/^hours-.*\.csv$/);

  await person.getByRole("button", { name: /^Fix Casey Therapist, .*9:00/ }).click();
  await page.getByRole("form", { name: "Fix a shift for Casey Therapist" }).getByLabel("Finished").fill("16:00");
  await page.getByRole("button", { name: "Save shift" }).click();
  await expect(person).toContainText("6 h 30 min");
  await person.getByRole("button", { name: /^Remove Casey Therapist, .*9:00/ }).click();
  await person.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Shift removed." })).toBeVisible();
  await expect(person).not.toContainText("6 h 30 min");
});
