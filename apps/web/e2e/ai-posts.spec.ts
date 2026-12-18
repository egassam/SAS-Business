import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

// The test server has no AI connected, so the built-in ideas answer (the same screens as with Claude).

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("Write it with AI: 3 captions in the post planner and 3 sets of words in the design studio, with Undo", async ({ page }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.goto("/marketing");
  await expect(page.getByText(/Write it with AI is in the post planner/)).toBeVisible();

  // Post planner.
  await page.getByRole("link", { name: /Post planner/ }).click();
  await page.getByRole("button", { name: "Add a post" }).click();
  const helper = page.getByRole("region", { name: "Write it with AI" });
  await helper.getByRole("button", { name: "Write 3 ideas" }).click();
  await expect(helper.getByRole("alert")).toHaveText("Type a few words about the post first.");
  await helper.getByLabel("What's the post about?").fill("Holiday special, 20% off massages");
  await helper.getByRole("button", { name: "Write 3 ideas" }).click();
  const ideas = helper.getByRole("listitem");
  await expect(ideas).toHaveCount(3);
  await expect(ideas.first()).toContainText("Healing Hands Massage");
  await expect(ideas.first()).toContainText("#HealingHandsMassage");
  await expect(helper.getByText(/gift certificates/i).first()).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectAccessible(page, `ai captions ${scheme} (${info.project.name})`);
  }
  await noHorizontalScroll(page);

  await page.getByLabel("Caption").fill("My own words");
  await helper.getByRole("button", { name: "Use idea 2" }).click();
  await expect(helper.getByRole("status")).toHaveText("Idea 2 is in the caption.");
  await expect(page.getByLabel("Caption")).toHaveValue(/Holiday special, 20% off massages/);
  await helper.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Caption")).toHaveValue("My own words");
  await helper.getByRole("button", { name: "Use idea 1" }).click();
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: /saved|planned|added/i }).first()).toBeVisible();

  // Design studio.
  await page.goto("/marketing/designs/new?kind=special");
  await expect(page.getByLabel("Headline")).not.toHaveValue("");
  const before = await page.getByLabel("Headline").inputValue();
  const words = page.getByRole("region", { name: "Write it with AI" });
  await words.getByLabel("What's the post about?").fill("Winter special, 20% off");
  await words.getByRole("button", { name: "Write 3 ideas" }).click();
  await expect(words.getByRole("listitem")).toHaveCount(3);
  await expectAccessible(page, `ai design words (${info.project.name})`);
  await words.getByRole("button", { name: "Use idea 1" }).click();
  await expect(page.getByLabel("Headline")).toHaveValue("Winter special, 20% off");
  await expect(page.getByLabel("Badge (optional)")).toHaveValue("20% off");
  await expect(page.getByLabel("Button (optional)")).toHaveValue("Book online today");
  await words.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Headline")).toHaveValue(before);

  // 320px wide with 200% text: nothing scrolls sideways.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
});
