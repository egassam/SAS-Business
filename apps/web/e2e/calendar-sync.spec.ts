import { expect, test } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

test("calendar sync: a private address for my calendar that says only 'Appointment', and my own calendar's busy times", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: plusDays(today, 2), time: "10:00" });
  await expect(page).toHaveURL(/\/schedule\?date=.*saved=1/);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Calendar sync/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Calendar sync" })).toBeVisible();
  const mine = page.getByRole("region", { name: "My appointments in my calendar" });
  // The owner may show client details only after confirming a BAA.
  await mine.getByRole("radio", { name: /Client initials/ }).check();
  await expect(mine.getByRole("button", { name: "Get my calendar address" })).toBeDisabled();
  await expectAccessible(page, "calendar sync (BAA question)");
  await mine.getByRole("radio", { name: /Just “Appointment”/ }).check();
  await mine.getByRole("button", { name: "Get my calendar address" }).click();
  const address = mine.getByLabel("Your private calendar address");
  await expect(address).toHaveValue(/\/api\/cal\/[A-Za-z0-9_-]+\.ics$/);
  await expect(mine.getByRole("link", { name: "Apple Calendar (iPhone, iPad, Mac)" })).toHaveAttribute("href", /^webcal:\/\//);
  await expect(mine.getByRole("link", { name: /Google Calendar/ })).toHaveAttribute("href", /calendar\.google\.com\/calendar\/r\?cid=webcal/);
  await expectAccessible(page, "calendar sync (address ready)");
  // Nothing scrolls sideways on a small phone (320px), even with the long address.
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // What the outside calendar gets: the time, and "Appointment"; never the client.
  const feed = await page.request.get(new URL(await address.inputValue()).pathname);
  expect(feed.status()).toBe(200);
  const text = await feed.text();
  expect(text).toContain("SUMMARY:Appointment");
  expect(text).not.toContain("Jamie");

  // Busy times in: only real calendar services' addresses are read.
  const busy = page.getByRole("region", { name: "Block times from my own calendar" });
  await busy.getByLabel("Your calendar’s secret address").fill("https://example.com/my.ics");
  await busy.getByRole("button", { name: "Add my calendar" }).click();
  await expect(busy.getByRole("alert")).toContainText("Google Calendar, Apple iCloud Calendar or Outlook");
  await expectAccessible(page, "calendar sync (address problem)");

  // A new address stops the old one.
  const oldPath = new URL(await address.inputValue()).pathname;
  await page.reload();
  await expect(mine).toContainText("Last checked by your calendar");
  await mine.getByRole("button", { name: "Make a new address" }).click();
  await expect(mine).toContainText("The old one has stopped working");
  const newPath = new URL(await mine.getByLabel("Your private calendar address").inputValue()).pathname;
  expect(newPath).not.toBe(oldPath);
  expect((await page.request.get(oldPath)).status()).toBe(404);
  expect((await page.request.get(newPath)).status()).toBe(200);
});
