import { expect, test } from "@playwright/test";
import { expectAccessible } from "./helpers";

// The public website, nosasbusiness.com (apps/site). Served by e2e/serve-site.mjs.
const SITE = "http://localhost:5175";
test.skip(!!process.env.E2E_BASE_URL, "The website is tested against its own server, not an installed copy.");

test("home page is accessible and fits a small phone", async ({ page }) => {
  await page.goto(`${SITE}/`);
  await expect(page.getByRole("heading", { level: 1, name: "All business. No SAS." })).toBeVisible();
  await expect(page.getByRole("img", { name: /today's sales/ })).toBeVisible();
  await expectAccessible(page, "website home");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  // 200% text at a phone width still doesn't scroll sideways.
  await page.setViewportSize({ width: 412, height: 800 });
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(412);
});

test("joining the early list: problems are announced, then a thank-you", async ({ page }) => {
  let sent: unknown = null;
  await page.route("**/api/early-list", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
  });
  await page.goto(`${SITE}/`);
  await page.getByRole("link", { name: "Join the early list" }).first().click();
  const join = page.getByRole("button", { name: "Join the early list" });
  await join.click();
  await expect(page.getByRole("alert")).toHaveText("Enter your name.");
  await expect(page.getByLabel("Your name", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Your name", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Your name", { exact: true }).fill("Jamie Rivera");
  await page.getByLabel("Email", { exact: true }).fill("jamie@");
  await join.click();
  await expect(page.getByRole("alert")).toHaveText("Enter an email address like name@example.com.");
  await page.getByLabel("Email", { exact: true }).fill("jamie@example.com");
  await join.click();
  await expect(page.getByRole("alert")).toHaveText("Choose your kind of business.");
  await page.getByLabel("Kind of business", { exact: true }).selectOption("Massage or bodywork");
  await expectAccessible(page, "website early list form");
  await join.click();
  await expect(page.getByRole("heading", { name: "You're on the list" })).toBeFocused();
  expect(sent).toMatchObject({ name: "Jamie Rivera", email: "jamie@example.com", businessType: "Massage or bodywork", website: "" });
});

test("a problem from the server is shown in plain words", async ({ page }) => {
  await page.route("**/api/early-list", (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"The early list isn\'t open yet. Email us instead."}' }));
  await page.goto(`${SITE}/#early-list`);
  await page.getByLabel("Your name", { exact: true }).fill("Jamie Rivera");
  await page.getByLabel("Email", { exact: true }).fill("jamie@example.com");
  await page.getByLabel("Kind of business", { exact: true }).selectOption("Restaurant or food");
  await page.getByRole("button", { name: "Join the early list" }).click();
  await expect(page.getByRole("alert")).toHaveText("The early list isn't open yet. Email us instead.");
  await expect(page.getByRole("button", { name: "Join the early list" })).toBeEnabled();
});

test("privacy and thank-you pages are accessible", async ({ page }) => {
  await page.goto(`${SITE}/privacy`);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
  await expect(page.getByRole("link", { name: "nosasbusiness@gmail.com" }).first()).toBeVisible();
  await expectAccessible(page, "website privacy");
  await page.goto(`${SITE}/thanks`);
  await expect(page.getByRole("heading", { level: 1, name: "You're on the list" })).toBeVisible();
  await expectAccessible(page, "website thanks");
});
