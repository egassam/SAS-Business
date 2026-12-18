import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function openMore(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "More" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Your business" })).toBeVisible();
}

test("More: the menu is in groups in ABC order, can be searched, and hides tools that are turned off", async ({ page }, info) => {
  await massagePractice(page);
  await openMore(page);
  const main = page.getByRole("main");
  const headings = await main.getByRole("heading", { level: 2 }).allTextContents();
  expect(headings).toEqual([...headings].sort((a, b) => a.localeCompare(b)));
  expect(headings).toEqual(expect.arrayContaining(["Booking and schedule", "Clients", "Selling", "Team and HR", "You", "Your business"]));

  // Items in each group are in ABC order.
  for (const title of headings) {
    const labels = await main.getByRole("region", { name: title, exact: true }).locator(".more-link strong").allTextContents();
    expect(labels.length, title).toBeGreaterThan(0);
    expect(labels, title).toEqual([...labels].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  }
  const teamAndHr = main.getByRole("region", { name: "Team and HR" });
  await expect(teamAndHr.getByRole("link", { name: /^HR/ })).toBeVisible();
  await expect(teamAndHr.getByRole("link", { name: /^Team/ })).toBeVisible();

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectAccessible(page, `more menu ${scheme} (${info.project.name})`);
  }

  // Search: matches words in the name or the description; a group with no matches disappears.
  const search = page.getByRole("searchbox", { name: "Search the menu" });
  await search.fill("gift");
  await expect(page.getByRole("status").filter({ hasText: "3 matches." })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Gift certificates/ })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Sell gift certificates online/ })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Clients", level: 2 })).toHaveCount(0);
  await search.fill("zzzz");
  await expect(page.getByRole("status").filter({ hasText: "Nothing matches." })).toBeVisible();
  await expectAccessible(page, `more menu no matches (${info.project.name})`);
  await search.fill("");
  await expect(main.getByRole("heading", { name: "Clients", level: 2 })).toBeVisible();

  // 320px wide with 200% text: no sideways scrolling.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // Turning a tool off hides its screens from More.
  await main.getByRole("link", { name: /^Modules/ }).click();
  await page.getByRole("checkbox", { name: /Customer Retention/ }).uncheck();
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByRole("status").or(page.getByRole("alert")).first()).toBeVisible();
  await openMore(page);
  await expect(main.getByRole("link", { name: /^Bring clients back/ })).toHaveCount(0);
  await expect(main.getByRole("link", { name: /^Customer retention/ })).toHaveCount(0);
  await expect(main.getByRole("link", { name: /^Intake forms/ })).toBeVisible();
});

test("More: intake forms, insurance statements and emergency access only show where HIPAA applies", async ({ page }) => {
  await massagePractice(page);
  await openMore(page);
  const main = page.getByRole("main");
  for (const name of [/^Intake forms/, /^Statements for insurance/, /^Emergency access/]) await expect(main.getByRole("link", { name })).toBeVisible();

  await main.getByRole("link", { name: /^HIPAA/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "HIPAA" })).toBeVisible();
  await page.getByRole("radio", { name: /^No/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved: HIPAA doesn't apply to your business.")).toBeVisible();
  await openMore(page);
  for (const name of [/^Intake forms/, /^Statements for insurance/, /^Emergency access/]) await expect(main.getByRole("link", { name })).toHaveCount(0);
  await expect(main.getByRole("link", { name: /^HIPAA/ })).toBeVisible();
});
