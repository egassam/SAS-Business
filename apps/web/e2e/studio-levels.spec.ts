import { expect, test, type Page } from "@playwright/test";
import { clientPhone, uid } from "./helpers";
import { H, check, signIn, sql } from "./workout-helpers";

/** Studios (owner, 2026-12-24): the sign-up list of kinds, and levels or belts. Fake data only. */

async function register(page: Page) {
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Owner");
  await page.getByLabel("Email").fill(`studio${uid()}@example.com`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Fake Dojo");
  await page.getByRole("button", { name: "Continue" }).click();
}

test("sign-up lists each kind of business under its heading, and a studio sets belts its students see", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  page.on("dialog", (d) => d.accept());
  await register(page);

  const studios = page.getByRole("group", { name: "Yoga, dance or martial arts studio" });
  await expect(studios.getByRole("radio")).toHaveCount(5);
  await expect(page.getByRole("heading", { name: "Lash, brow and waxing" })).toBeVisible();
  await check(page, "kinds of business");
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-kinds.png`, fullPage: true });
  // Not chosen yet, and found by another word.
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose the type that fits best");
  await page.getByLabel("Search").fill("karate");
  await expect(page.getByText("1 match.")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(2);
  await page.getByRole("radio", { name: "Martial arts studio" }).check();
  // The choice stays in sight when the search moves on.
  await page.getByLabel("Search").fill("piano");
  await expect(page.getByRole("group", { name: "Your choice" }).getByRole("radio", { name: "Martial arts studio" })).toBeChecked();
  await check(page, "kinds of business, searched");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("the usual ones for this type: Martial arts studio.")).toBeVisible();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;

  // Its own suggested services.
  await page.goto("/services");
  await expect(page.locator("option", { hasText: "Trial martial arts lesson" })).toHaveCount(1);
  await expect(page.locator("option", { hasText: "Reformer introduction" })).toHaveCount(0);

  // The list: ready-made belts, then changed.
  await page.goto("/more");
  await page.getByRole("region", { name: "Gyms and studios" }).getByRole("link", { name: /^Levels or belts/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Levels or belts" })).toBeVisible();
  await check(page, "levels, none yet");
  await page.getByRole("button", { name: "Use Belts" }).click();
  await expect(page.getByText("Your list is ready.")).toBeVisible();
  await page.getByLabel("Level name").fill("");
  await page.getByRole("button", { name: "Add level" }).click();
  await expect(page.getByText("Enter a name, like Yellow belt or Beginner.")).toBeVisible();
  await page.getByLabel("Level name").fill("Red belt");
  await page.getByRole("button", { name: "Add level" }).click();
  await expect(page.getByText("Red belt added.")).toBeVisible();
  await page.getByRole("button", { name: "Up Red belt" }).click();
  await expect(page.getByText("Red belt moved up.")).toBeVisible();
  await expect(page.getByRole("list").filter({ hasText: "White belt" }).getByRole("listitem").nth(7)).toContainText("Red belt");
  await page.getByRole("button", { name: "Rename White belt" }).click();
  await page.getByLabel("New name for White belt").fill("Beginner white");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Renamed to Beginner white.")).toBeVisible();
  await page.getByRole("button", { name: "Remove Purple belt" }).click();
  await expect(page.getByText("Purple belt was taken off your list.")).toBeVisible();
  await check(page, "levels");
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-levels.png`, fullPage: true });

  // A student reaches one.
  const email = `kid${uid()}@example.com`;
  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email } })).json()).id as string;
  await page.goto(`/clients/${clientId}`);
  const level = page.getByRole("region", { name: "Level", exact: true });
  await expect(level).toContainText("No level yet.");
  await level.getByRole("button", { name: "Set level" }).click();
  await expect(level.getByLabel("Level", { exact: true })).toHaveValue(/.+/);
  await check(page, "setting a level");
  await level.getByRole("button", { name: "Save level" }).click();
  await expect(level).toContainText("Beginner white since");
  // The next one up is offered.
  await level.getByRole("button", { name: "Set a new level" }).click();
  await expect(level.getByLabel("Level", { exact: true }).locator("option:checked")).toHaveText("Yellow belt");
  await level.getByRole("button", { name: "Save level" }).click();
  await expect(level).toContainText("Yellow belt since");
  await level.getByText("All levels reached (2)").click();
  await check(page, "a student's levels");

  // The student sees it.
  const slug = `dojo-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [businessId, slug]);
  const m = await clientPhone(browser, info);
  await m.goto(`/portal/${slug}`);
  await signIn(m, email);
  const mine = m.getByRole("region", { name: "Level", exact: true });
  await expect(mine).toContainText("Yellow belt since");
  await mine.getByText("Earlier levels").click();
  await expect(mine).toContainText("Beginner white");
  await check(m, "portal with a level");
  await m.context().close();
});
