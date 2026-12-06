import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

const FIRST = "2026-12-01"; // a Tuesday
const long = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

async function swipe(page: Page, dx: number, dy = 0) {
  await page.evaluate(
    ({ dx, dy }) => {
      const el = document.querySelector(".cal-swipe")!;
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + 40;
      const touch = (cx: number, cy: number) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(x, y)], changedTouches: [touch(x, y)] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [touch(x + dx, y + dy)] }));
    },
    { dx, dy },
  );
}

test("calendar: the date bar stays on screen while scrolling, and swiping moves a day, week or month", async ({ page }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.goto(`/schedule?date=${FIRST}&view=day`);
  const title = page.locator(".cal-title");
  await expect(title).toHaveText("Tuesday, December 1, 2026");

  // Scrolled down to the evening hours, the ‹ Today › buttons are still there.
  // (On phones the content scrolls in its own area; on desktop the page scrolls.)
  await page.locator(".cal-grid").evaluate((el) => {
    const main = document.querySelector("main")!;
    const scroller = main.scrollHeight > main.clientHeight + 1 ? main : document.scrollingElement!;
    scroller.scrollTop += el.getBoundingClientRect().bottom - window.innerHeight + 100;
  });
  // The page title and quick links are scrolled away; the date bar isn't.
  await expect(page.getByRole("heading", { level: 1, name: "Schedule" })).not.toBeInViewport();
  await expect(page.getByRole("button", { name: "Next day" })).toBeInViewport();
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(title).toHaveText("Wednesday, December 2, 2026");
  await expectAccessible(page, "schedule scrolled, date bar pinned");

  if (info.project.name !== "phone") return;
  // Swipe left: next; right: previous; mostly up-and-down: nothing.
  await swipe(page, -150);
  await expect(title).toHaveText("Thursday, December 3, 2026");
  await swipe(page, 150);
  await expect(title).toHaveText("Wednesday, December 2, 2026");
  await swipe(page, 70, 200);
  await expect(title).toHaveText("Wednesday, December 2, 2026");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(title).toHaveText("Nov 29 – Dec 5, 2026");
  await swipe(page, -150);
  await expect(title).toHaveText("December 6 – 12, 2026");
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(title).toHaveText("December 2026");
  await swipe(page, -150);
  await expect(title).toHaveText("January 2027");
  await swipe(page, 150);
  await expect(title).toHaveText("December 2026");
});

test("booking forever: skip the dates that are already taken and book the rest", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const taken = plusDays(FIRST, 14);
  await bookAppointment(page, { client: "Morgan Lee", newClient: true, date: taken, time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: FIRST, time: "10:00", weekly: true });
  const alert = page.getByRole("alert").filter({ hasText: "That would double-book." });
  await expect(alert).toContainText("1 date doesn't work");
  await expect(alert.getByRole("list", { name: "Dates that don't work" })).toHaveText(long(taken));
  await expectAccessible(page, "double-booking with skip");

  await alert.getByRole("button", { name: "Skip this date and book the rest" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Appointment booked. Skipped 1 date that was already taken: ${long(taken)}.` })).toBeVisible();

  // That week has Morgan only; the weeks around it have Jamie.
  await page.goto(`/schedule?date=${taken}&view=day`);
  await expect(page.getByRole("button", { name: /Morgan Lee/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(0);
  await page.goto(`/schedule?date=${plusDays(taken, 7)}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(1);
  await page.goto(`/schedule?date=${plusDays(FIRST, 7 * 500)}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(1);
});

test("booking forever: a clash with another never-ending series can't be skipped, and it says why", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await bookAppointment(page, { client: "Morgan Lee", newClient: true, date: plusDays(FIRST, 7), time: "10:00", weekly: true });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: FIRST, time: "10:00", weekly: true });
  const alert = page.getByRole("alert").filter({ hasText: "That would double-book." });
  await expect(alert).toContainText("Skipping dates won't fix this");
  await expect(alert.getByRole("button", { name: /Skip/ })).toHaveCount(0);
  await expectAccessible(page, "double-booking that can't be skipped");
});
