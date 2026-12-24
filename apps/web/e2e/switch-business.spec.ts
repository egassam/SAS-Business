import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, fillEmailedCode, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("switch business: someone in two businesses taps the name at the top to switch", async ({ page }) => {
  const { email } = await massagePractice(page);
  // One business: the name is a plain link home.
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("button", { name: /switch business/ })).toHaveCount(0);

  // A second business of their own.
  await page.goto("/setup");
  await expect(page.getByText(/Free for 30 days\. Then \$49\.00 a month working alone, or \$99\.00 a month for a team of up to 5, with everything but texting included\. Cancel any time\./)).toBeVisible();
  await page.getByLabel("Business name").fill("Riverside Studio");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  // Wait for setup to finish saving before leaving the page.
  await expect(page).not.toHaveURL(/\/setup/);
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

  // A closed business's screen still has the name to switch back.
  await banner.getByRole("button", { name: /switch business/ }).click();
  await banner.getByRole("button", { name: /Riverside Studio/ }).last().click();
  await page.goto("/your-data");
  const closing = page.getByRole("region", { name: "Close this business" });
  await closing.getByRole("button", { name: "Close this business…" }).click();
  await closing.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(closing, email);
  await closing.getByRole("checkbox", { name: /I understand everything in Riverside Studio/ }).check();
  await closing.getByRole("button", { name: "Close business" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Riverside Studio is closed" })).toBeVisible();
  const back = banner.getByRole("button", { name: /Riverside Studio.*switch business/ });
  await back.click();
  await expect(banner.getByRole("button", { name: /Riverside Studio/ }).last()).toContainText("Closed");
  await banner.getByRole("button", { name: /Healing Hands Massage/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
});
