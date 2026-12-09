import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

async function snap(page: Page, info: TestInfo, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png` });
}

test("a client books online without signing in, and it lands on the schedule", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);

  // Working hours every day, 9 to 5.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();

  // Turn on online booking.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Online booking/ }).click();
  // The test runs on localhost, like a home install: the notice says the page only opens on your Wi-Fi (online it is not shown).
  await expect(page.getByText(/only opens on your own Wi-Fi/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Online booking" })).toBeVisible();
  const slug = `healing-${info.project.name}-${uid()}`;
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByLabel("Minimum notice in hours").fill("0");
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();
  await expect(page.getByRole("img", { name: "QR code for your booking page" })).toBeVisible();
  await expectAccessible(page, "booking settings");

  // A client, not signed in, books in their own browser.
  const clientContext = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await clientContext.newPage();
  await client.goto(`/book/${slug}`);
  await expect(client.getByRole("heading", { level: 1, name: "Book with Healing Hands Massage" })).toBeVisible();
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await client.getByLabel("Or pick another date").fill(plusDays(today, 2));
  await client.getByRole("radio", { name: "10:15 AM" }).check();
  await client.getByLabel("Your name").fill("Riley Booker");
  await client.getByLabel("Email").fill("riley@example.com");
  await client.getByLabel("Phone").fill("555-010-7777");
  // The cancellation policy is shown, and booking waits until the client agrees to it.
  await expect(client.getByRole("region", { name: "Cancellation policy" })).toContainText("Please give more than 24 hours' notice");
  await expect(client.getByRole("button", { name: /^Book 60-minute massage at 10:15 AM/ })).toBeDisabled();
  await expectAccessible(client, "public booking page");
  await snap(client, info, "14-booking-page");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: /^Book 60-minute massage at 10:15 AM/ }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await expectAccessible(client, "booking confirmation");

  // The same time is no longer offered.
  await client.goto(`/book/${slug}`);
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  await client.getByLabel("Or pick another date").fill(plusDays(today, 2));
  // Times are back to back: 9:00 still fits before the 15-minute buffer; 11:30 starts after it, with no 10:30 or 11:45 in between.
  await expect(client.getByRole("radio", { name: "9:00 AM" })).toBeVisible();
  await expect(client.getByRole("radio", { name: "11:30 AM" })).toBeVisible();
  await expect(client.getByRole("radio", { name: "10:15 AM" })).toHaveCount(0);
  await expect(client.getByRole("radio", { name: "11:45 AM" })).toHaveCount(0);
  await clientContext.close();

  // It is on the owner's schedule, with the new client.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByLabel("Go to date").fill(plusDays(today, 2));
  await expect(page.getByRole("button", { name: /10:15 AM – 11:15 AM\s*Riley Booker/ })).toBeVisible();
});
