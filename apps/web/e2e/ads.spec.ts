import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  await noHorizontalScroll(page);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-${name.replace(/\W+/g, "-")}.png`, fullPage: true });
}

test("ads: make an ad with checked words, get its link, count a booking from it, and record spend", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  page.on("dialog", (d) => d.accept());
  await massagePractice(page);

  // Working hours every day and online booking on.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Working hours and time off/ }).click();
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByRole("button", { name: "Save working hours" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Working hours saved." })).toBeVisible();

  // Before booking is on, the Ads page says to turn it on.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /^Ads/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ads" })).toBeVisible();
  await expect(page.getByText(/so people who see your ad can book right away/)).toBeVisible();
  await check(page, "ads empty");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Online booking/ }).click();
  const slug = `ads-${info.project.name}-${uid()}`;
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByLabel("Minimum notice in hours").fill("0");
  await page.getByRole("checkbox", { name: /Turn on online booking/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Online booking is on." })).toBeVisible();

  // Make an ad from starter words.
  await page.goto("/marketing/ads");
  await page.getByRole("link", { name: "Make an ad" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Make an ad" })).toBeVisible();
  await page.getByLabel("Ad name (just for you)").fill("New client special");
  await page.getByRole("button", { name: "Fill in starter words" }).click();
  await expect(page.getByLabel("Main words (above the picture)")).toHaveValue(/first massage/);
  await expect(page.getByText("No problems found")).toBeVisible();

  // Words that hint at a health condition are flagged, live.
  await page.getByLabel("Main words (above the picture)").fill("Is your back pain getting worse? Book a massage today.");
  await expect(page.getByText(/don't allow ads that say or hint that the reader has a health condition/)).toBeVisible();
  await page.getByLabel("Main words (above the picture)").fill("Massage for back pain relief. Your first massage, special price.");
  await expect(page.getByText("No problems found")).toBeVisible();
  await page.getByLabel("Area (town or zip code)").fill("Austin, TX");
  await page.getByLabel("Miles around it").fill("10");
  await page.getByLabel("Daily budget ($)").fill("10");
  await page.getByLabel("Starts").fill("2026-12-01");
  await page.getByLabel("Ends").fill("2026-12-10");
  await expect(page.getByText("10 days at $10.00 a day: about $100.00 in all.")).toBeVisible();
  await check(page, "ad editor new");
  await page.getByRole("button", { name: "Save and get the ad's link" }).click();

  // The ad's link, and how to run it.
  const linkText = page.locator("code").filter({ hasText: "?ad=new-client-special-" });
  await expect(linkText).toBeVisible();
  const link = (await linkText.textContent())!;
  expect(link).toContain(`/book/${slug}?ad=new-client-special-`);
  await expect(page.getByText(/only opens on your computer and Wi-Fi/)).toBeVisible(); // the test runs on localhost
  await expect(page.getByText(/Never upload your client list/)).toBeVisible();
  await expect(page.getByText("Austin, TX, 10 miles around").first()).toBeVisible();
  await check(page, "ad editor saved");

  // Someone books through the ad's link.
  const clientContext = await browser.newContext({ ...info.project.use });
  const client = await clientContext.newPage();
  await client.goto(link.replace(/^https?:\/\/[^/]+/, ""));
  await client.getByRole("radio", { name: /60-minute massage/ }).check();
  const today = await client.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await client.getByLabel("Or pick another date").fill(plusDays(today, 2));
  await client.getByRole("radio", { name: "10:15 AM" }).check();
  await client.getByLabel("Your name").fill("Riley Booker");
  await client.getByLabel("Email").fill("riley@example.com");
  await client.getByLabel("Phone").fill("555-010-7777");
  await client.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await client.getByRole("button", { name: /^Book 60-minute massage at 10:15 AM/ }).click();
  await expect(client.getByRole("heading", { name: "You're booked!" })).toBeFocused();
  await clientContext.close();

  // It counts for the ad; spend goes into expenses; cost per new client is worked out.
  await page.reload();
  const results = page.getByRole("region", { name: "Results" });
  await expect(results.getByRole("row", { name: /Bookings from the ad's link/ })).toContainText("1");
  await expect(results.getByRole("row", { name: /New clients/ })).toContainText("1");
  await results.getByLabel("Amount spent ($)").fill("20");
  await results.getByLabel("Clicks", { exact: true }).fill("16");
  await results.getByRole("button", { name: "Add spending" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Spending saved and added to your expenses." })).toBeVisible();
  await expect(results.getByRole("row", { name: /Cost per new client/ })).toContainText("$20.00");
  await expect(results.getByRole("row", { name: /Cost per click/ })).toContainText("$1.25");
  await expect(page.getByRole("button", { name: "Delete ad" })).toHaveCount(0);
  await check(page, "ad results");
  if (process.env.SCREENSHOT_DIR) {
    for (const name of ["Run it as a paid ad", "Results"]) await page.getByRole("region", { name }).screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-ad-${name.replace(/\W+/g, "-")}.png` });
  }

  await page.getByRole("link", { name: "← Ads" }).click();
  await expect(page.getByRole("link", { name: /New client special · Draft.*1 booking, 1 new client · \$20\.00 spent · \$20\.00 per new client/ })).toBeVisible();
  await check(page, "ads list");
});
