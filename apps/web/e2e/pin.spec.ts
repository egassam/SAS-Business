import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("PIN lock: set a PIN, lock and unlock, wrong PIN, and lock after inactivity", async ({ page }) => {
  test.setTimeout(120_000);
  const { password } = await massagePractice(page);

  // Account and security → Set a PIN.
  await page.goto("/account");
  const pinSection = page.getByRole("region", { name: "PIN lock" });
  await expect(pinSection).toContainText("Off");
  await pinSection.getByRole("button", { name: "Set a PIN" }).click();
  await pinSection.getByLabel("New PIN", { exact: true }).fill("1234");
  await pinSection.getByLabel("New PIN again").fill("1234");
  await pinSection.getByLabel("Your password").fill(password);
  await pinSection.getByRole("button", { name: "Save PIN" }).click();
  await expect(pinSection.getByText("Pick a PIN that is not a straight run like 1234.")).toBeVisible();
  await pinSection.getByLabel("New PIN", { exact: true }).fill("4827");
  await pinSection.getByLabel("New PIN again").fill("4827");
  await pinSection.getByRole("button", { name: "Save PIN" }).click();
  await expect(pinSection.getByRole("status").filter({ hasText: "PIN lock is on." })).toBeVisible();
  await expectAccessible(page, "account with PIN lock");

  // Lock from the header; nothing of the app shows; a wrong PIN says how many tries are left.
  await page.goto("/clients");
  await expect(page.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Locked" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expect(page.getByLabel("PIN")).toBeFocused();
  await expectAccessible(page, "lock screen");
  await noHorizontalScroll(page);
  await page.getByLabel("PIN").fill("0001");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("alert")).toContainText("4 tries left");
  await expect(page.getByLabel("PIN")).toBeFocused();
  await page.getByLabel("PIN").fill("4827");
  await page.getByRole("button", { name: "Unlock" }).click();
  // Back where it was.
  await expect(page.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/clients");

  // After the idle time it locks by itself (the clock is moved forward instead of waiting).
  await page.clock.install();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
  await page.clock.fastForward("13:30");
  await expect(page.getByRole("dialog", { name: "Are you still there?" })).toContainText("No Sass Business will lock");
  await page.clock.fastForward("02:00");
  await expect(page.getByRole("heading", { level: 1, name: "Locked" })).toBeVisible();
  await page.getByLabel("PIN").fill("4827");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Clients/ })).toBeVisible();
});
