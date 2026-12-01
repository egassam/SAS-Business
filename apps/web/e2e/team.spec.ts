import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("team: add a chiropractor in one click; they join with their own account; booking offers their services", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // More → Team → Chiropractor.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Team/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  await expect(page.getByRole("region", { name: /On your team/ })).toContainText("Massage therapist · Owner");
  await page.getByRole("button", { name: "Chiropractor" }).click();
  await expect(page.getByRole("button", { name: "Chiropractor" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Invite a chiropractor" })).toBeFocused();
  const email = `chiro${Date.now()}@example.com`;
  await page.getByLabel("Their name (optional)").fill("Casey Chiro");
  await page.getByLabel("Their email").fill(email);
  await page.getByRole("button", { name: "Get an invitation link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "3 chiropractor services were added" })).toBeVisible();
  const link = await page.getByLabel(/Link for Casey Chiro/).inputValue();
  expect(link).toMatch(/\/join#[A-Za-z0-9_-]{40,}$/);
  await expect(page.getByRole("region", { name: "Waiting to join" })).toContainText("Casey Chiro");
  await expectAccessible(page, "team page");
  await noHorizontalScroll(page);

  // The chiropractor, on their own device (signed out), creates an account and joins.
  const use = test.info().project.use;
  const theirs = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const chiro = await theirs.newPage();
  await chiro.goto(link);
  await expect(chiro.getByRole("heading", { level: 1, name: "Join the team" })).toBeVisible();
  await expect(chiro.getByText("Healing Hands Massage invited you to join as a chiropractor.")).toBeVisible();
  await expect(chiro.getByLabel("Email")).toHaveValue(email);
  await expectAccessible(chiro, "join page");
  await noHorizontalScroll(chiro);
  await chiro.getByLabel("Your name").fill("Casey Chiro");
  await chiro.getByLabel("Password").fill("a long test password");
  await chiro.getByRole("button", { name: "Create account and join" }).click();
  // They are in the practice; it is health care, so two-step sign-in comes first.
  await expect(chiro.getByRole("heading", { level: 1, name: "Welcome, Casey" })).toBeVisible();
  await expect(chiro.getByRole("link", { name: "Turn on two-step sign-in" })).toBeVisible();
  await theirs.close();

  // Back on the owner's device: Casey is on the team.
  await page.reload();
  await expect(page.getByRole("region", { name: /On your team \(2\)/ })).toContainText("Casey Chiro");
  await expect(page.getByRole("region", { name: /On your team/ })).toContainText("Chiropractor · Staff");
  await expect(page.getByRole("region", { name: "Waiting to join" })).toHaveCount(0);

  // Their services are there to price, and the booking form offers them only with Casey.
  await page.goto("/services");
  await expect(page.getByText("Chiropractic adjustment", { exact: true })).toBeVisible();
  // With a chiropractor on the team, chiropractic suggestions and "who does it" appear.
  await expect(page.getByLabel("Choose a service").locator("optgroup")).toHaveCount(2);
  await expect(page.getByLabel("Choose a service").locator("option", { hasText: "Spinal decompression" })).toHaveCount(1);
  await expect(page.getByLabel("Who does it", { exact: true }).locator("option")).toHaveText(["Anyone on the team", "Massage therapist", "Chiropractor"]);
  await page.goto("/schedule/new");
  await page.getByLabel("With").selectOption({ label: "Casey Chiro (Chiropractor)" });
  const service = page.getByLabel("Service");
  await expect(service.locator("option", { hasText: "Chiropractic adjustment" })).toHaveCount(1);
  await expect(service.locator("option", { hasText: "60-minute massage" })).toHaveCount(0);
  await page.getByLabel("With").selectOption({ label: "Casey Therapist (Massage therapist)" });
  await expect(service.locator("option", { hasText: "60-minute massage" })).toHaveCount(1);
  await expect(service.locator("option", { hasText: "Chiropractic adjustment" })).toHaveCount(0);
});
