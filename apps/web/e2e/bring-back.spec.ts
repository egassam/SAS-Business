import { expect, test } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

test("books the next visit after checkout, and lists who to bring back", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // Riley comes every 4 weeks and was last in 5 weeks ago.
  await bookAppointment(page, { client: "Riley Park", newClient: true, date: plusDays(today, -63), time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Riley Park", date: plusDays(today, -35), time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Jamie is checked out today and books the next visit before leaving.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: today, time: "13:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await page.getByRole("link", { name: "Check out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await page.getByRole("button", { name: /^Complete sale/ }).click();
  const next = page.getByRole("region", { name: "Book Jamie Rivera's next visit" });
  await expect(next).toContainText("Suggested:");
  await expectAccessible(page, "receipt with next visit");
  await next.getByRole("link", { name: "Book the next visit" }).click();
  await expect(page.getByLabel("Client", { exact: true })).toHaveValue(/.+/);
  await expect(page.getByLabel("Client", { exact: true }).locator("option:checked")).toHaveText("Jamie Rivera");
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(plusDays(today, 28));
  await expect(page.getByLabel("Service", { exact: true }).locator("option:checked")).toHaveText("60-minute massage");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // The list: Riley, not Jamie (booked).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Bring clients back/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bring clients back" })).toBeVisible();
  const list = page.getByRole("list", { name: "Clients to bring back" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("Riley Park");
  await expect(list).toContainText("Usually every 4 weeks");
  await expect(list).toContainText("7 days past their usual time");
  await expect(page.getByRole("heading", { name: "1 to reach out to" })).toBeVisible();
  await expect(list.getByRole("link", { name: "Book Riley Park" })).toBeVisible();
  await expectAccessible(page, "bring clients back");
  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  const sideways = () =>
    page.evaluate(() => {
      const main = document.querySelector("main")!;
      const wide = [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => `${e.tagName}.${e.className}`).slice(0, 5);
      return { by: Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth), wide };
    });
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways()).toEqual({ by: 0, wide: [] });
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways()).toEqual({ by: 0, wide: [] });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // Don't suggest, then suggest again; skip for 30 days.
  await list.getByRole("button", { name: "Don't suggest Riley Park" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Riley Park won't be suggested." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nobody to reach out to" })).toBeVisible();
  await page.getByText("Not suggested (1)").click();
  await expectAccessible(page, "bring clients back, not suggested");
  await page.getByRole("button", { name: "Suggest again: Riley Park" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: "Skip for 30 days: Riley Park" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Riley Park is skipped for 30 days." })).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(0);
});
