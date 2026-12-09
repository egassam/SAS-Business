import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("business page: set it up, turn it on, and see it as a visitor", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await page.goto("/services");
  await page.getByLabel("Service name").fill("Signature massage");
  await page.getByLabel("Length in minutes").fill("60");
  await page.getByLabel("Price in dollars (optional)").fill("70");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Signature massage/ })).toBeVisible();

  await page.goto("/marketing");
  await page.getByRole("link", { name: /Business page/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Business page" })).toBeVisible();
  const slug = `healing-${info.project.name}-${uid()}`;
  await page.getByLabel("Page address").fill(slug);
  await page.getByLabel("Tagline (optional)").fill("Relax, recover and feel like yourself");
  await page.getByLabel("About us (optional)").fill("Licensed massage therapy in Springfield since 2015.");
  await page.getByLabel("Hours (optional)").fill("Monday to Friday, 9 AM to 6 PM\nSaturdays by appointment");
  await page.getByLabel("Address (optional)").fill("12 Elm St, Springfield, IL 62701");
  await page.getByLabel("Phone (optional)").fill("(555) 010-0000");
  await page.getByLabel("Instagram").fill("instagram.com/healinghands");
  await page.getByRole("checkbox", { name: /Page is on/ }).check();
  // A link without https:// is explained.
  await page.getByRole("button", { name: "Save page" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter the Instagram link as a full web address");
  await page.getByLabel("Instagram").fill("https://instagram.com/healinghands");
  await page.getByRole("button", { name: "Save page" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Your page is live." })).toBeVisible();
  await expect(page.getByRole("img", { name: "QR code for your business page" })).toBeVisible();
  await expectAccessible(page, "business page settings");
  await noHorizontalScroll(page);

  // A visitor, not signed in.
  const { baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, timezoneId } = info.project.use;
  const visitorContext = await browser.newContext({ baseURL: baseURL ?? "http://localhost:5174", viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, timezoneId });
  const visitor = await visitorContext.newPage();
  await visitor.goto(`/p/${slug}`);
  await expect(visitor.getByRole("heading", { level: 1, name: "Healing Hands Massage" })).toBeVisible();
  await expect(visitor.getByText("Relax, recover and feel like yourself")).toBeVisible();
  await expect(visitor).toHaveTitle("Healing Hands Massage · Relax, recover and feel like yourself");
  const services = visitor.getByRole("region", { name: "Services and prices" });
  await expect(services).toContainText("Signature massage");
  await expect(services).toContainText("$70.00");
  await expect(visitor.getByRole("region", { name: "Hours" })).toContainText("Saturdays by appointment");
  await expect(visitor.getByRole("region", { name: "Cancellation policy" })).toContainText("Please give more than 24 hours' notice");
  await expect(visitor.getByRole("link", { name: "Call (555) 010-0000" })).toHaveAttribute("href", "tel:5550100000");
  await expect(visitor.getByRole("link", { name: /Directions/ })).toHaveAttribute("href", /google\.com\/maps\/search/);
  await expect(visitor.getByRole("link", { name: /Instagram/ })).toHaveAttribute("href", "https://instagram.com/healinghands");
  await expectAccessible(visitor, "public business page");
  await noHorizontalScroll(visitor);

  // Turned off: the page is gone.
  await page.getByRole("checkbox", { name: /Page is on/ }).uncheck();
  await page.getByRole("button", { name: "Save page" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your page is off" })).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { level: 1, name: "This page is not available." })).toBeVisible();
  await visitorContext.close();
});
