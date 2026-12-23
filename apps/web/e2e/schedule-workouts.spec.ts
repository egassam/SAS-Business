import { expect, test } from "@playwright/test";
import { H, check, gym, sql } from "./workout-helpers";

test("schedule: Workouts link, videos to answer, time set aside for them, and Workouts from a visit", async ({ page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const { base, clientId, businessId } = await gym(page);
  const main = page.getByRole("main");

  // Off: nothing about workouts on the Schedule or with the working hours.
  await page.goto("/schedule");
  await expect(main.getByRole("navigation", { name: "Quick links" }).or(main.locator(".quick-links")).first()).toBeVisible();
  await expect(main.getByRole("link", { name: "Workouts" })).toHaveCount(0);
  await page.goto("/availability");
  await expect(page.getByRole("heading", { name: "Time off", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Time to answer videos" })).toHaveCount(0);

  await page.request.put(`${base}/fitness`, { headers: H, data: { on: true } });
  await page.request.post(`${base}/fitness/exercises/starter`, { headers: H, data: {} });
  const me = (await (await page.request.get("/api/auth/me")).json()).user.id as string;
  expect((await page.request.put(`${base}/fitness/clients/${clientId}/trainers`, { headers: H, data: { trainers: [me] } })).ok()).toBe(true);

  // Time set aside every week, for the weekday of the visit below.
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  await page.goto("/availability");
  const card = page.getByRole("region", { name: "Time to answer videos" });
  await expect(card.getByText("None set aside.")).toBeVisible();
  await card.getByLabel("Day of the week").selectOption(String(weekday));
  await card.getByLabel("Starts at").fill("12:00");
  await card.getByLabel("How long").selectOption("60");
  await card.getByRole("button", { name: "Set aside this time" }).click();
  await expect(card.getByText("Added. It's on the schedule every week.")).toBeVisible();
  await card.getByRole("button", { name: "Set aside this time" }).click();
  await expect(card.getByRole("alert")).toContainText("already time set aside then");
  await check(page, "time to answer videos");

  // A visit with someone they train, and a video waiting.
  expect(
    (await page.request.post(`${base}/appointments`, { headers: H, data: { staffUserId: me, clientId, date: day, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true } })).status(),
  ).toBe(201);
  await sql("WITH k AS (INSERT INTO fitness_form_checks (business_id, client_id, trainer_id, sent_at) VALUES ($1,$2,$3,now()) RETURNING id) INSERT INTO fitness_videos (business_id, check_id, state) SELECT $1, id, 'ready' FROM k", [businessId, clientId, me]);
  await page.goto(`/schedule?date=${day}&view=day`);
  const box = page.getByRole("region", { name: "Videos to answer" });
  await expect(box).toContainText("One video is waiting for your answer.");
  await expect(page.getByRole("link", { name: /12:00 PM – 1:00 PM.*Answer videos/ })).toBeVisible();
  await check(page, "schedule with videos to answer");

  // From the visit straight to the client's workouts.
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await check(page, "a visit with its Workouts button");
  await page.getByRole("dialog").getByRole("link", { name: "Workouts" }).click();
  await expect(page).toHaveURL(new RegExp(`/workouts/people/${clientId}`));

  // The set-aside time and the box both open the videos.
  for (const open of [page.getByRole("link", { name: /Answer videos$/ }).filter({ hasText: "12:00" }), box.getByRole("link", { name: "Answer videos" })]) {
    await page.goto(`/schedule?date=${day}&view=day`);
    await open.click();
    await expect(page.getByRole("heading", { level: 1, name: "Workouts" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Videos to answer" })).toBeVisible();
  }

  // The link to the machine list; removing the time takes it off the schedule.
  await page.getByRole("link", { name: "Set aside time to answer videos" }).click();
  await card.getByRole("button", { name: /^Remove/ }).click();
  await expect(card.getByText("None set aside.")).toBeVisible();
  await page.goto(`/schedule?date=${day}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /12:00 PM/ })).toHaveCount(0);
  await main.getByRole("link", { name: "Workouts", exact: true }).click();
  await expect(page.getByText("Leg press").first()).toBeVisible();
});
