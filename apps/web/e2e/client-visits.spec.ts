import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("schedule: find a client and see all their visits, open one on the schedule; the client page lists them too", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  // A weekly regular (past and upcoming visits) and someone else.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: "2026-12-01", time: "10:00", weekly: true, service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Morgan Lee", newClient: true, date: "2027-01-05", time: "13:30", service: "90-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  await page.goto("/schedule");
  await page.getByText("Find a client's visits").click();
  const search = page.getByLabel("Client name or phone");
  await search.fill("zzz");
  await expect(page.getByText("No client matches “zzz”.")).toBeVisible();
  await search.fill("jam");
  await expect(page.getByRole("list", { name: "Matching clients" }).getByRole("button")).toHaveCount(1);
  // Only the search result: on a Tuesday her weekly visit is also on today's schedule.
  await page.getByRole("list", { name: "Matching clients" }).getByRole("button", { name: "Jamie Rivera" }).click();

  const found = page.getByRole("region", { name: "Jamie Rivera" });
  await expect(found.getByRole("heading", { name: /^Upcoming \(\d+\)$/ })).toBeVisible();
  await expect(found.getByRole("heading", { name: /^Past \(\d+\)$/ })).toBeVisible();
  const upcoming = found.getByRole("list", { name: "Upcoming visits for Jamie Rivera" });
  await expect(upcoming.getByText(/60-minute massage · 60 min · with Casey Therapist · Every week/).first()).toBeVisible();
  await expect(found.getByText("Morgan Lee")).toHaveCount(0);
  await expectAccessible(page, "client visit search");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // A visit opens on its day, in the visit dialog.
  await upcoming.getByRole("link").first().click();
  await expect(page.getByRole("dialog", { name: "Jamie Rivera" })).toBeVisible();
  await expect(page).not.toHaveURL(/open=/);

  // The client's own page lists the same visits.
  await page.keyboard.press("Escape");
  await page.goto("/clients");
  await page.getByRole("link", { name: /Jamie Rivera/ }).click();
  const section = page.getByRole("region", { name: "Visits" });
  await expect(section.getByRole("list", { name: "Upcoming visits for Jamie Rivera" }).getByRole("listitem").first()).toBeVisible();
  await expectAccessible(page, "client page visits");
});
