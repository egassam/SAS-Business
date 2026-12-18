import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";


async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("new post: quick links add 'Book online: <link>', and every link can be tested before posting", async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // Before the booking page is on, there's nothing to add, only a hint.
  await page.goto("/marketing/planner");
  await page.getByRole("button", { name: "Add a post" }).click();
  await expect(page.getByText("Turn on online booking, gift certificates, group classes or memberships")).toBeVisible();

  // Turn on online booking.
  await page.goto("/online-booking");
  await expect(page.getByRole("heading", { level: 1, name: "Online booking" })).toBeVisible();
  const slug = `links-${info.project.name}-${uid()}`.toLowerCase();
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();

  await page.goto("/marketing/planner");
  await page.getByRole("button", { name: "Add a post" }).click();
  const quick = page.getByRole("group", { name: "Add a link" });
  await expect(quick.getByRole("button", { name: "+ Booking page" })).toBeVisible();
  // Gift certificates aren't sold online here, so no button for them.
  await expect(quick.getByRole("button", { name: "+ Gift certificates" })).toHaveCount(0);

  const caption = page.getByLabel("Caption");
  await caption.fill("Fall into relaxation this week!");
  await quick.getByRole("button", { name: "+ Booking page" }).click();
  const origin = new URL(page.url()).origin;
  const bookUrl = `${origin}/book/${slug}`;
  await expect(caption).toHaveValue(`Fall into relaxation this week!\nBook online: ${bookUrl}`);
  await expect(page.getByRole("status").filter({ hasText: "Added the booking page link." })).toBeVisible();

  // Test your links: the booking link opens in a new tab and is recognised.
  const check = page.getByRole("region", { name: "Test your links" });
  const bookLink = check.getByRole("link", { name: `${bookUrl} (opens in a new tab)` });
  await expect(bookLink).toHaveAttribute("href", bookUrl);
  await expect(bookLink).toHaveAttribute("target", "_blank");
  await expect(check).toContainText("Your booking page.");
  const popup = context.waitForEvent("page");
  await bookLink.click();
  const tab = await popup;
  await expect(tab).toHaveURL(bookUrl);
  await tab.close();

  // A typed link to a page that's off gets a warning; another site is named as such.
  await caption.fill(`${await caption.inputValue()}\nGifts: ${origin}/gift/${slug}\nhttps://example.com/spa`);
  await expect(check).toContainText("Your gift certificate page is turned off");
  await expect(check.getByRole("link", { name: "Sell gift certificates online" })).toHaveAttribute("href", "/online-gifts");
  await expect(check).toContainText("Another website.");

  // What it will look like (owner, 2026-12-18): Facebook keeps the link; Instagram says "link in bio".
  await page.getByRole("checkbox", { name: "Instagram" }).check();
  const preview = page.getByRole("region", { name: "What it will look like" });
  const fb = preview.getByRole("article", { name: "Facebook preview" });
  const ig = preview.getByRole("article", { name: "Instagram preview" });
  await expect(fb).toContainText(`Book online: ${bookUrl}`);
  await expect(fb).toContainText("Healing Hands Massage");
  // On a phone, a switch shows one at a time; on a wide screen both show.
  const igSwitch = preview.getByRole("radio", { name: "Instagram" });
  if (await igSwitch.isVisible()) {
    await expect(ig).toBeHidden();
    await igSwitch.check();
    await expect(fb).toBeHidden();
  }
  await expect(ig).toContainText("Book online: link in bio");
  await expect(ig).not.toContainText(origin);
  await expect(ig).toContainText("Instagram needs a picture.");

  // The Facebook link box is always there with Facebook ticked, and says what's missing.
  await page.getByRole("checkbox", { name: "Make the picture the link on Facebook" }).check();
  await expect(page.getByText("This needs a picture. Until then, the post goes out as usual.")).toBeVisible();

  await expectAccessible(page, "new post with quick links");
  await noHorizontalScroll(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // Saved: the post in the list keeps its links tappable.
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
  await expect(page.getByRole("link", { name: `${bookUrl} (opens in a new tab)` }).first()).toBeVisible();
});
