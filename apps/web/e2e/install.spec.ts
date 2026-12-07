import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

test("install on your phone: steps for the device, and a code to scan from a computer", async ({ page }, info) => {
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Install on your phone/ }).click();
  await expect(page.getByRole("heading", { name: "Install on your phone", level: 1 })).toBeVisible();
  const ua = await page.evaluate(() => navigator.userAgent);
  if (/Android/.test(ua)) {
    await expect(page.getByRole("heading", { name: "On this Android phone" })).toBeVisible();
  } else if (/iPhone|iPad/.test(ua)) {
    await expect(page.getByRole("heading", { name: "On this iPhone or iPad" })).toBeVisible();
  } else {
    // A computer. Online it shows a code the phone's camera can scan; here the test opens the app at
    // localhost, which a phone can't reach, so the page says to use Phone mode's address instead.
    const host = new URL(page.url()).hostname;
    if (host === "localhost" || host === "127.0.0.1") await expect(page.getByText(/only works on this computer/)).toBeVisible();
    else await expect(page.getByRole("img", { name: /QR code that opens http/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "On an iPhone or iPad" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "On an Android phone" })).toBeVisible();
  }
  await expect(page.getByText("Add to Home Screen").first()).toBeVisible();
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-16-install.png`, fullPage: true });
  await expectAccessible(page, `install (${info.project.name})`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // 320px wide and 200% text still fit.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const narrow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(narrow).toBeLessThanOrEqual(0);
});
