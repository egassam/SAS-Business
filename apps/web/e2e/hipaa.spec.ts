import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

test("HIPAA: starts at Yes for a massage practice; the owner can change it, with a warning", async ({ page }) => {
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^HIPAA/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "HIPAA" })).toBeVisible();
  const group = page.getByRole("group", { name: "Does HIPAA apply to your business?" });
  await expect(group.getByRole("radio", { name: /^Yes/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expectAccessible(page, "hipaa");

  await group.getByRole("radio", { name: /^No/ }).check();
  await expect(page.getByText(/Only choose No if HIPAA really doesn't apply/)).toBeVisible();
  await expectAccessible(page, "hipaa warning");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "HIPAA doesn't apply" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("radio", { name: /^No/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Yes/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "HIPAA applies" })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
