import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** At 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

/** The preview's color at a spot (0 to 1 across and down). */
const pixel = (page: Page, x: number, y: number) =>
  page.locator(".design-preview canvas").evaluate(
    (c: HTMLCanvasElement, xy: [number, number]) => Array.from(c.getContext("2d")!.getImageData(Math.floor(c.width * xy[0]), Math.floor(c.height * xy[1]), 1, 1).data.slice(0, 3)),
    [x, y] as [number, number],
  );

// Owner, 2026-12-18: "We need to do better with designs": photos (their own and free ones), layouts, fonts, colors,
// and the web address or QR code on the design.
test("design studio: a photo layout with a free photo, a font, your own color, the web address and QR code; your own photos", async ({ page }, info) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  // Online booking on, so "Goes to" offers the booking page.
  await page.goto("/online-booking");
  await page.getByLabel("Booking page name").fill(`photos-${info.project.name}-${uid()}`.toLowerCase());
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();

  await page.goto("/marketing/designs/new?kind=gift-certificates");
  await expect(page.getByLabel("Headline")).toHaveValue("Give the gift of relaxation");
  const before = await pixel(page, 0.5, 0.5);

  // Photo behind words: a free photo is chosen to start; pick another.
  await page.getByRole("radio", { name: /^Photo behind words/ }).check();
  const photoCard = page.getByRole("region", { name: "Photo" });
  await expect(photoCard.getByRole("radio", { name: "Hot stones and white flowers on a back" })).toBeChecked();
  await photoCard.getByLabel("Show").selectOption({ label: "Free photos: Calm and yoga" });
  await photoCard.getByRole("radio", { name: "A lotus flower in soft light" }).check();
  await photoCard.getByLabel("Part of the photo to keep").selectOption("top");
  // The photo is drawn (the middle isn't the plain color any more).
  await expect.poll(() => pixel(page, 0.5, 0.5)).not.toEqual(before);

  await page.getByRole("radio", { name: "Elegant" }).check();
  await page.getByRole("radio", { name: "Your own color" }).check();
  await page.getByLabel("Your color").fill("#7c3aed");

  // The web address and a QR code, to the booking page.
  await page.getByRole("radio", { name: "Both" }).check();
  await expect(page.getByLabel("Goes to")).toHaveValue("booking");
  await expect(page.getByText("Pictures on Facebook and Instagram can't be tapped.")).toBeVisible();
  await expectAccessible(page, "design editor with a photo layout");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Save design" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  // Everything is kept.
  await page.reload();
  await expect(page.getByRole("radio", { name: /^Photo behind words/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: "A lotus flower in soft light" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Elegant" })).toBeChecked();
  await expect(page.getByLabel("Your color")).toHaveValue("#7c3aed");
  await expect(page.getByRole("radio", { name: "Both" })).toBeChecked();
  await expect(page.getByLabel("Goes to")).toHaveValue("booking");

  // Your own photos: add one (it's chosen), then remove it.
  await page.getByRole("radio", { name: /^Photo and words/ }).check();
  await photoCard.getByLabel("Show").selectOption({ label: "Your photos (0)" });
  await expect(photoCard.getByText("No photos yet.")).toBeVisible();
  await photoCard.locator('input[type="file"]').setInputFiles({ name: "room.jpg", mimeType: "image/jpeg", buffer: readFileSync(new URL("../public/stock/candles.jpg", import.meta.url)) });
  await expect(photoCard.getByRole("status")).toHaveText("Photo added and chosen for this design.");
  const mine = photoCard.getByRole("radio", { name: /^Your photo 1, added/ });
  await expect(mine).toBeChecked();
  await expectAccessible(page, "design editor with your photos");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await photoCard.getByRole("button", { name: /^Remove Your photo 1/ }).click();
  await photoCard.getByRole("button", { name: "Yes, remove" }).click();
  await expect(photoCard.getByRole("status")).toHaveText("Photo removed.");
  await expect(photoCard.getByText("No photos yet.")).toBeVisible();
  await expect(page.getByText("Choose a photo. Until then, the design shows your colors.")).toBeVisible();

  // Centered layout, no photo needed: the photo card goes away.
  await page.getByRole("radio", { name: /^Centered/ }).check();
  await expect(page.getByRole("region", { name: "Photo" })).toHaveCount(0);
  await expectAccessible(page, "design editor, centered");

  if (process.env.DESIGN_SHOTS) {
    for (const layout of ["Classic", "Centered", "Photo behind words", "Photo and words", "Framed panel"]) {
      await page.getByRole("radio", { name: new RegExp(`^${layout}`) }).check();
      if (layout.startsWith("Photo") || layout === "Framed panel") {
        await page.getByRole("region", { name: "Photo" }).getByLabel("Show").selectOption({ label: "Free photos: Massage and spa" });
        await page.getByRole("radio", { name: "Hot stones and white flowers on a back" }).check();
      }
      for (const size of ["Square post (Instagram, Facebook)", "Story or reel cover (tall)", "Facebook or Google cover (wide)"]) {
        await page.getByLabel("Size").selectOption({ label: size });
        await page.waitForTimeout(400);
        await page.locator(".design-preview canvas").screenshot({ path: `${process.env.DESIGN_SHOTS}/${info.project.name}-${size.split(" ")[0]}-${layout.replace(/ /g, "-")}.png` });
      }
    }
  }
});
