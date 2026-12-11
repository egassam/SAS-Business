import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

const bg = (page: import("@playwright/test").Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("light or dark: chosen on this device, overriding the phone, and kept after reload", async ({ page }, info) => {
  await massagePractice(page);
  // The phone is in dark mode.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Light or dark/ }).click();
  await expect(page.getByRole("heading", { name: "Light or dark", level: 1 })).toBeVisible();
  const group = page.getByRole("group", { name: "How the app looks" });
  await expect(group.getByRole("radio", { name: /Match my phone/ })).toBeChecked();
  const darkBg = await bg(page);

  await group.getByRole("radio", { name: /^Light/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await bg(page)).not.toBe(darkBg);
  const lightBg = await bg(page);
  await expectAccessible(page, `appearance light (${info.project.name})`);

  // Kept after reload, and still light while the phone says dark.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await bg(page)).toBe(lightBg);
  await expect(page.getByRole("radio", { name: /^Light/ })).toBeChecked();

  // Dark while the phone is light.
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("radio", { name: /^Dark/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await bg(page)).toBe(darkBg);
  await expectAccessible(page, `appearance dark (${info.project.name})`);

  // Back to following the phone.
  await page.getByRole("radio", { name: /Match my phone/ }).check();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  expect(await bg(page)).toBe(lightBg);
  await expectAccessible(page, `appearance auto (${info.project.name})`);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const narrow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(narrow).toBeLessThanOrEqual(0);
});
