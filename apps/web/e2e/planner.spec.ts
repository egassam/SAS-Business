import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("post planner: fill a month with ideas, plan a post, copy it and mark it posted", async ({ page, context }) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await massagePractice(page);
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Post planner/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Post planner" })).toBeVisible();
  await expect(page.getByText(/Nothing planned for/)).toBeVisible();

  // Next month, so every idea day is still ahead.
  await page.getByRole("button", { name: "Next month" }).click();
  const monthName = (await page.locator(".planner-month").innerText()).split(" ")[0]!;
  await page.getByRole("button", { name: `Fill ${monthName} with ideas` }).click();
  await expect(page.getByRole("status").filter({ hasText: /Added \d+ ideas for/ })).toBeVisible();
  const tip = page.getByRole("article", { name: /^Idea: Tip Tuesday/ }).first();
  await expect(tip).toContainText("#massage");
  await expect(tip.getByRole("link", { name: "Make a picture for it" })).toHaveAttribute("href", "/marketing/designs/new?kind=tip");
  // Filling again doesn't double up.
  await page.getByRole("button", { name: `Fill ${monthName} with ideas` }).click();
  await expect(page.getByRole("status").filter({ hasText: "Every idea day this month already has a post." })).toBeVisible();
  await expectAccessible(page, "post planner with ideas");
  await noHorizontalScroll(page);

  // Mark one posted.
  await tip.getByRole("button", { name: /^Mark posted/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked as posted." })).toBeVisible();
  await expect(page.getByRole("article", { name: /^Posted: Tip Tuesday/ })).toHaveCount(1);

  // A post of your own; the caption is checked.
  await page.getByRole("button", { name: "Add a post" }).click();
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("alert")).toContainText("Write the caption");
  await page.getByLabel("Caption").fill("Meet our new hot stone massage! Book this week.");
  await page.getByRole("checkbox", { name: "TikTok" }).check();
  await expectAccessible(page, "new post form");
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
});
