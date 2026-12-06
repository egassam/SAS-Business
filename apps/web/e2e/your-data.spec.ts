import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { Secret, TOTP } from "otpauth";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("your data: the owner confirms it's them and downloads everything in one file", async ({ page }) => {
  test.setTimeout(120_000);
  const { secret } = await massagePractice(page);
  const code = () => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Morgan Fakeclient", newClient: true, date: today, time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Your data/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
  const button = page.getByRole("button", { name: "Download all data" });
  await expect(button).toBeDisabled();
  await expectAccessible(page, "your data");

  // A wrong password is announced.
  await page.getByLabel("Your password").fill("not my password");
  await page.getByLabel("Two-step code").fill(code());
  await button.click();
  await expect(page.getByRole("alert")).toContainText("That password is not right.");
  await expectAccessible(page, "your data with an error");

  // The right password and code: the file downloads.
  await page.getByLabel("Your password").fill("a long test password");
  await page.getByLabel("Two-step code").fill(code());
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toMatch(/^business-data-\d{4}-\d{2}-\d{2}\.zip$/);
  await expect(page.getByRole("status").filter({ hasText: "Your data is downloading." })).toBeVisible();
  const files = unzipSync(new Uint8Array(readFileSync((await download.path())!)));
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["README.txt", "clients.csv", "appointments.csv", "team.csv", "activity_log.csv"]));
  expect(strFromU8(files["clients.csv"]!)).toContain("Morgan Fakeclient");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
});
