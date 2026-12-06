import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("retention: the home screen tile opens the retention tools, with how many clients to bring back", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // Riley comes every 4 weeks and was last in 5 weeks ago.
  await bookAppointment(page, { client: "Riley Park", newClient: true, date: plusDays(today, -63), time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Riley Park", date: plusDays(today, -35), time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // The home screen's Retention tile is a link now, not "Soon".
  await page.goto("/");
  const tools = page.getByRole("region", { name: "Your tools" });
  await expect(tools.getByText("Soon")).toHaveCount(0);
  await page.getByRole("link", { name: "Open Retention" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Customer retention" })).toBeVisible();

  const grid = page.locator("main ul.report-grid");
  for (const name of ["Bring clients back", "Automatic emails", "Rewards", "Win-back emails", "Reviews"]) {
    await expect(grid.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  }
  await expect(grid.getByRole("link", { name: /Bring clients back/ })).toContainText("1 client to bring back");
  await expectAccessible(page, "customer retention");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  const opens: Array<[RegExp, string]> = [
    [/Bring clients back/, "Bring clients back"],
    [/Automatic emails/, "Automatic emails"],
    [/Rewards/, "Rewards"],
    [/Win-back emails/, "Email campaigns"],
    [/Reviews/, "Business page"],
  ];
  // Each tile opens its tool, and the tool's back link leads back to Customer retention.
  await page.goto("/retention");
  for (const [tile, heading] of opens) {
    await grid.getByRole("link", { name: tile }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.getByRole("main").getByRole("link", { name: "Customer retention", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Customer retention" })).toBeVisible();
  }

  // Opened from Marketing, the same tool leads back to Marketing.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Automatic emails/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Automatic emails" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Marketing", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Marketing" })).toBeVisible();

  // Also in More.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Customer retention/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Customer retention" })).toBeVisible();
});
