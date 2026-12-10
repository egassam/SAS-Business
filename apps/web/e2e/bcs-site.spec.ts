import { expect, test } from "@playwright/test";
import { expectAccessible } from "./helpers";

// The owner's practice site, bcswellnessmhk.com (sites/bcswellnessmhk). Served by e2e/serve-site.mjs.
const SITE = "http://localhost:5176";
test.skip(!!process.env.E2E_BASE_URL, "The website is tested against its own server, not an installed copy.");

const sideways = (page: import("@playwright/test").Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const BOOK = "https://app.nosasbusiness.com/book/bcs-wellness";
const GIFT = "https://app.nosasbusiness.com/gift/bcs-wellness";

test("BCS Wellness: a home page with booking and gift certificates, and pages for Doug, services and contact", async ({ page }) => {
  await page.goto(`${SITE}/`);
  await expect(page.getByRole("heading", { level: 1, name: "Massage for recovery, performance and everyday aches" })).toBeVisible();
  // Booking and gift certificates first, going to the app's online pages.
  for (const link of await page.getByRole("link", { name: "Book online" }).all()) await expect(link).toHaveAttribute("href", BOOK);
  await expect(page.getByRole("link", { name: "Buy a gift certificate online" })).toHaveAttribute("href", GIFT);
  await expect(page.getByRole("link", { name: "Buy a gift certificate", exact: true })).toHaveAttribute("href", GIFT);
  await expect(page.getByText("60 minutes · $100").first()).toBeVisible();

  const pages: Array<[string, string, string]> = [
    ["About Doug", "/about", "About Doug"],
    ["Services", "/services", "Services"],
    ["Hours and contact", "/contact", "Hours and contact"],
    ["Home", "/", "Massage for recovery, performance and everyday aches"],
  ];
  for (const [link, path, heading] of pages) {
    if (path !== "/") {
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: link }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
    } else {
      await page.goto(`${SITE}/`);
    }
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: link })).toHaveAttribute("aria-current", "page");
    // Doug takes texts only: no call links anywhere.
    await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
    await expect(page.locator('a[href^="sms:+17853412331"]').first()).toBeVisible();
    await expectAccessible(page, `BCS Wellness ${link}`);
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 412, height: 800 });
  }

  await page.goto(`${SITE}/about`);
  await expect(page.getByText("I'm Doug Sellers, and I've been a massage therapist for 33 years.")).toBeVisible();
  await page.goto(`${SITE}/services`);
  await expect(page.getByText("Sports contract massage")).toHaveCount(0);
  await page.goto(`${SITE}/contact`);
  await expect(page.getByText("Doug takes texts, not calls.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Email bcswellnessmhk@gmail.com" })).toHaveAttribute("href", "mailto:bcswellnessmhk@gmail.com");
  // Following HIPAA as a practice (owner, 2026-12-10): no health details by email.
  await expect(page.getByRole("main").getByText("Please don't send health details by email. Doug will ask about them at your visit.")).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("BCS Wellness: the cancellation policy comes from the app's settings, with the page's own words if the app can't be reached", async ({ page }) => {
  const POLICY = "https://app.nosasbusiness.com/api/book/bcs-wellness/policy";
  // The app can't be reached: the policy written in the page stays.
  await page.route(POLICY, (r) => r.abort());
  await page.goto(`${SITE}/`);
  await expect(page.getByRole("heading", { name: "Cancellation policy" })).toBeVisible();
  await expect(page.getByText("Please give more than 24 hours' notice to cancel or change your appointment.")).toBeVisible();
  // The app answers: the page shows the owner's current policy, as text (never as markup).
  await page.unroute(POLICY);
  await page.route(POLICY, (r) =>
    r.fulfill({ json: { business: "BCS Wellness", lines: ["Please give more than 48 hours' notice to cancel or change your appointment.", "<b>Emergencies</b> are always excused."] }, headers: { "access-control-allow-origin": "*" } }),
  );
  await page.goto(`${SITE}/contact`);
  const policy = page.getByRole("region", { name: "Cancellation policy" });
  await expect(policy).toContainText("Please give more than 48 hours' notice");
  await expect(policy).toContainText("<b>Emergencies</b> are always excused.");
  await expect(policy).not.toContainText("24 hours");
  await expectAccessible(page, "BCS Wellness contact with cancellation policy");
});

test("BCS Wellness: a missing page says so and leads home", async ({ page }) => {
  const res = await page.goto(`${SITE}/no-such-page`);
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "That page isn't here" })).toBeVisible();
  await expectAccessible(page, "BCS Wellness not found");
  await page.getByRole("link", { name: "Go to the BCS Wellness home page" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Massage for recovery");
});
