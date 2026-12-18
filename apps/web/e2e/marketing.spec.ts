import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("design studio: make a special-offer post, save it, download it, and a business card with a QR code", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // From the home screen to marketing.
  await page.getByRole("link", { name: "Open Marketing" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Marketing" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Post planner/ })).toBeVisible();
  await expectAccessible(page, "marketing home");
  await page.getByRole("link", { name: /Design studio/ }).click();
  await expect(page.getByText("Nothing saved yet.")).toBeVisible();
  await expectAccessible(page, "design studio");
  await noHorizontalScroll(page);

  // A special offer: the wording is filled in for a massage practice.
  await page.getByRole("link", { name: /Special offer/ }).click();
  await expect(page.getByLabel("Headline")).toHaveValue("Massage special");
  await expect(page.getByLabel("Badge (optional)")).toHaveValue("20% off");
  await page.getByRole("button", { name: "Try another idea" }).click();
  await expect(page.getByLabel("Headline")).toHaveValue("This week only");
  await page.getByLabel("Badge (optional)").fill("$20 off");
  await page.getByRole("radio", { name: "Warm and cozy" }).check();
  // The preview describes itself, and the description is ready to paste when posting.
  await expect(page.getByRole("img", { name: /Preview: Healing Hands Massage\. This week only\. \$20 off\./ })).toBeVisible();
  await expect(page.getByLabel("Image description")).toHaveValue(/This week only\. \$20 off\./);
  await expectAccessible(page, "design editor");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Save design" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download image" }).click();
  expect((await download).suggestedFilename()).toBe("this-week-only-post.png");

  // A business card with a QR code; its link must be a web address.
  await page.goto("/marketing/designs/new?kind=business-card");
  await page.getByLabel("Your name").fill("Casey Therapist");
  await page.getByLabel("Title (optional)").fill("Licensed massage therapist");
  await page.getByRole("radio", { name: "QR code" }).check();
  await expect(page.getByLabel("Goes to")).toHaveValue("other");
  await page.getByLabel("Other web address").fill("my booking page");
  await page.getByRole("button", { name: "Save design" }).click();
  await expect(page.getByRole("alert")).toContainText("starting with https://");
  await page.getByLabel("Other web address").fill("https://nosasbusiness.com/book/healing-hands");
  await page.getByRole("button", { name: "Save design" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Print 10 cards" })).toBeVisible();

  // Both are listed; one can be deleted.
  await page.getByRole("link", { name: "Design studio" }).first().click();
  const saved = page.getByRole("region", { name: "Your designs" });
  await expect(saved).toContainText("This week only");
  await expect(saved).toContainText("Casey Therapist");
  await saved.getByRole("button", { name: "Delete Casey Therapist" }).click();
  await saved.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Deleted "Casey Therapist".' })).toBeVisible();
  await saved.getByRole("link", { name: "Open This week only" }).click();
  await expect(page.getByLabel("Badge (optional)")).toHaveValue("$20 off");
  await expect(page.getByRole("radio", { name: "Warm and cozy" })).toBeChecked();
});
