import { expect, test } from "@playwright/test";
import { expectAccessible } from "./helpers";

// The owner's practice site, bcswellnessmhk.com (sites/bcswellnessmhk). Served by e2e/serve-site.mjs.
const SITE = "http://localhost:5176";
test.skip(!!process.env.E2E_BASE_URL, "The website is tested against its own server, not an installed copy.");

const sideways = (page: import("@playwright/test").Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("BCS Wellness: accessible, fits a small phone and 200% text, and booking emails Doug", async ({ page }) => {
  await page.goto(`${SITE}/`);
  await expect(page.getByRole("heading", { level: 1, name: "Massage for recovery, performance and everyday aches" })).toBeVisible();
  await expect(page.getByText("33 years of experience, 26 of them with K-State Athletics")).toBeVisible();
  for (const name of ["About Doug", "Services", "Hours", "Gift certificates", "Book a massage"]) {
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  }
  // Booking and gift certificates go to the app's online pages.
  for (const link of await page.getByRole("link", { name: "Book online" }).all()) {
    await expect(link).toHaveAttribute("href", "https://app.nosasbusiness.com/book/bcs-wellness");
  }
  expect(await page.getByRole("link", { name: "Book online" }).count()).toBeGreaterThanOrEqual(3);
  await expect(page.getByRole("link", { name: "Buy a gift certificate online" })).toHaveAttribute("href", "https://app.nosasbusiness.com/gift/bcs-wellness");
  await expect(page.getByText("Sports contract massage")).toHaveCount(0);
  await expect(page.getByText("Online booking is coming soon.")).toHaveCount(0);
  const email = page.getByRole("link", { name: "Email bcswellnessmhk@gmail.com" });
  await expect(email).toHaveAttribute("href", /^mailto:bcswellnessmhk@gmail\.com\?subject=/);
  // The navigation jumps to each part of the page.
  await page.getByRole("navigation", { name: "On this page" }).getByRole("link", { name: "Services" }).click();
  await expect(page).toHaveURL(/#services$/);
  await expectAccessible(page, "BCS Wellness home");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 412, height: 800 });
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("BCS Wellness: a missing page says so and leads home", async ({ page }) => {
  const res = await page.goto(`${SITE}/no-such-page`);
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "That page isn't here" })).toBeVisible();
  await expectAccessible(page, "BCS Wellness not found");
  await page.getByRole("link", { name: "Go to the BCS Wellness home page" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Massage for recovery");
});
