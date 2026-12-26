import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { turnOnTwoStep, uid } from "./helpers";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page, label: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(
      results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
      `${label} (${scheme}) accessibility violations`,
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function snap(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${info.project.name}-${name}.png` });
}

const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** A Tuesday 8 to 14 days from today (Chicago): far enough ahead that cancelling a visit is never a late cancellation. */
const FIRST = (() => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const day = new Date(`${today}T00:00:00Z`).getUTCDay();
  return plusDays(today, 7 + ((2 - day + 7) % 7 || 7));
})();

/** A massage therapist signs up, sets up the practice and turns on two-step sign-in. */
async function massagePractice(page: Page) {
  const email = `sched${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Therapist");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Massage therapy/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await turnOnTwoStep(page, email);
  await page.getByRole("link", { name: "Go to your dashboard" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
}

test("books an every-2-weeks appointment that repeats forever and blocks double-booking decades later", async ({ page }, info) => {
  test.setTimeout(90_000);
  await massagePractice(page);

  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Schedule" })).toBeVisible();
  await expectAccessible(page, "schedule (empty)");

  await page.getByRole("link", { name: "New appointment" }).click();
  await page.getByLabel("New client's name").fill("Jamie Rivera");
  await page.getByLabel("Service", { exact: true }).selectOption({ label: "60-minute massage" });
  await page.getByLabel("Date", { exact: true }).fill(FIRST);
  await page.getByLabel("Start time").fill("10:00");
  await page.getByLabel("Repeats").selectOption("weekly");
  await page.getByLabel("How often").selectOption("2");
  await expect(page.getByRole("checkbox", { name: "Tuesday" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Never/ })).toBeChecked();
  await expect(page.getByText("Every 2 weeks on Tuesday at 10:00 AM, forever")).toBeVisible();
  await expectAccessible(page, "new appointment with repeat");
  await expectNoHorizontalScroll(page);
  await snap(page, info, "7-new-appointment");
  await page.getByRole("button", { name: "Book appointment" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await expect(page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ })).toBeVisible();

  // 20 years later, in the same every-2-weeks rhythm, the visit is still there.
  const far = plusDays(FIRST, 14 * 520);
  await page.getByLabel("Go to date").fill(far);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toBeVisible();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(1);
  await expectAccessible(page, "schedule week, 20 years out");
  await expectNoHorizontalScroll(page);
  await snap(page, info, "8-schedule-20-years-out");

  // Another client on that far-future date at 10:30 is refused, with the date named.
  await page.getByRole("link", { name: "New appointment" }).click();
  await page.getByRole("button", { name: "Add a new client" }).click();
  await page.getByLabel("New client's name").fill("Morgan Lee");
  await page.getByLabel("Date", { exact: true }).fill(far);
  await page.getByLabel("Start time").fill("10:30");
  await page.getByRole("button", { name: "Book appointment" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "That would double-book." });
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport();
  await expect(alert).toContainText(new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric" }).format(new Date(`${far}T00:00:00Z`)));
  await expectAccessible(page, "double-booking message");
  await snap(page, info, "9-double-booking");

  // One week later is free (the series is every 2 weeks).
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Morgan Lee" });
  await page.getByLabel("Date", { exact: true }).fill(plusDays(far, 7));
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Cancel one visit of the series; the series continues.
  await page.getByLabel("Go to date").fill(plusDays(FIRST, 14));
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await expect(page.getByText("Every 2 weeks on Tuesday at 10:00 AM, forever")).toBeVisible();
  await page.getByRole("button", { name: "Cancel this visit" }).click();
  await expectAccessible(page, "visit actions");
  await page.getByRole("button", { name: /Cancel visit on/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Visit cancelled\.$/ })).toBeVisible();
  await expect(page.getByText("No appointments.")).toBeVisible();
  await page.getByRole("button", { name: /Next day/ }).click();
  await page.getByLabel("Go to date").fill(plusDays(FIRST, 28));
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toBeVisible();

  // Change the series from a later visit on: new time; earlier visits keep theirs.
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await page.getByRole("button", { name: "Change from this visit on" }).click();
  await page.getByLabel("New start time").fill("14:00");
  await page.getByLabel("Service", { exact: true }).selectOption({ label: "90-minute massage" });
  await expectAccessible(page, "change series form");
  await page.getByRole("button", { name: /^Change from \w{3}, / }).click();
  await expect(page.getByRole("status").filter({ hasText: "Earlier visits are unchanged." })).toBeVisible();
  await expect(page.getByRole("button", { name: /2:00 PM – 3:30 PM\s*Jamie Rivera/ })).toBeVisible();
  await page.getByLabel("Go to date").fill(FIRST);
  await expect(page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ })).toBeVisible();
  await page.getByLabel("Go to date").fill(plusDays(FIRST, 14 * 100));
  await expect(page.getByRole("button", { name: /2:00 PM – 3:30 PM\s*Jamie Rivera/ })).toBeVisible();

  // Clients and More screens.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients", exact: true }).click();
  await expect(page.getByText("Jamie Rivera")).toBeVisible();
  await expect(page.getByText("Morgan Lee")).toBeVisible();
  await expectAccessible(page, "clients");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Services/ }).click();
  await expect(page.getByText("90-minute massage", { exact: true })).toBeVisible();
  await expectAccessible(page, "services");
});
