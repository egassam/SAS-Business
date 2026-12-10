import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("switch business: someone in two businesses taps the name at the top to switch", async ({ page }) => {
  await massagePractice(page);
  // One business: the name is a plain link home.
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("button", { name: /switch business/ })).toHaveCount(0);

  // A second business of their own.
  await page.goto("/setup");
  await page.getByLabel("Business name").fill("Riverside Studio");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Other business/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.goto("/");
  const toggle = banner.getByRole("button", { name: /Riverside Studio.*switch business/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(banner.getByRole("button", { name: /Riverside Studio/ }).last()).toHaveAttribute("aria-current", "true");
  await expectAccessible(page, "business switcher open");
  await noHorizontalScroll(page);
  // Escape closes it and returns to the name.
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();

  await toggle.click();
  await banner.getByRole("button", { name: /Healing Hands Massage/ }).click();
  await expect(banner.getByRole("button", { name: /Healing Hands Massage.*switch business/ })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
});
