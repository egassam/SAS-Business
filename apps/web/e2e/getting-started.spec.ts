import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

const H = { "x-sas-request": "1" };
const e2eDb = () => Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString();

async function sql(query: string, params: unknown[] = []) {
  const db = new pg.Client({ connectionString: e2eDb() });
  await db.connect();
  await db.query(query, params);
  await db.end();
}

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(overflow, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

const openMore = async (page: Page) => {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "More" })).toBeVisible();
};

test("Getting started: the home card gives the next step, steps tick themselves off, and it can be skipped or hidden", async ({ page }) => {
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const card = page.getByRole("region", { name: "Getting started" });
  await expect(card.getByText(/^0 of 7 done\. Next:/)).toBeVisible();
  await expect(card.getByRole("link", { name: "Set your services and prices" })).toBeVisible();
  await check(page, "home with getting started");

  await card.getByRole("link", { name: "See the whole list" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Getting started" })).toBeVisible();
  await expect(page.getByText("0 of 7 done.")).toBeVisible();
  await page.getByRole("button", { name: "I don't need this: Invite your team" }).click();
  await expect(page.getByText("1 of 7 done.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Invite your team (not needed)" })).toBeVisible();
  await check(page, "getting started list");

  // A real client ticks its step by itself.
  expect((await page.request.post(`/api/businesses/${me.businesses[0].id}/clients`, { headers: H, data: { name: "Fake Person" } })).ok()).toBe(true);
  await page.goto("/");
  await expect(card.getByText(/^2 of 7 done/)).toBeVisible();
  await card.getByRole("button", { name: "Hide this" }).click();
  await expect(card).toHaveCount(0);

  // More brings it back.
  await openMore(page);
  await page.getByRole("link", { name: /^Getting started/ }).click();
  await expect(page.getByRole("heading", { name: "Bring in your clients (done)" })).toBeVisible();
  const show = page.getByRole("checkbox", { name: /Show this on my home screen/ });
  await expect(show).not.toBeChecked();
  const saved = page.waitForResponse((r) => r.url().endsWith("/getting-started") && r.request().method() === "PUT");
  await show.check();
  await saved;
  await expect(show).toBeChecked();
  await page.goto("/");
  await expect(card).toBeVisible();
});

test("Modules: parts a business doesn't use are off to begin with, and turning one on or off changes the menu", async ({ page }) => {
  await massagePractice(page);
  await openMore(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: /^Email and reminders/ })).toBeVisible();
  for (const name of [/^Memberships/, /^Group classes/, /^Check in members/]) await expect(main.getByRole("link", { name })).toHaveCount(0);

  await main.getByRole("link", { name: /^Modules/ }).click();
  const gym = page.getByRole("group", { name: "Gyms and studios" });
  const health = page.getByRole("group", { name: "Health care" });
  await expect(gym.getByRole("checkbox", { name: /Memberships/ })).not.toBeChecked();
  for (const name of [/Intake forms/, /SOAP notes/, /Statements for insurance/]) await expect(health.getByRole("checkbox", { name })).toBeChecked();
  await gym.getByRole("checkbox", { name: /Group classes/ }).check();
  await health.getByRole("checkbox", { name: /Intake forms/ }).uncheck();
  await check(page, "modules with menu parts");
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByText("Your tools were saved.")).toBeVisible();
  await openMore(page);
  await expect(main.getByRole("link", { name: /^Group classes/ })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Intake forms/ })).toHaveCount(0);
});

test("the ? beside a screen's title says how that screen works, with the coach under it", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/services");
  const q = page.getByRole("button", { name: "About this screen" });
  await q.click();
  const win = page.getByRole("dialog");
  await expect(win.getByRole("heading", { level: 1 })).not.toHaveText(/AI coach/);
  await expect(win.getByRole("heading", { level: 2, name: "AI coach" })).toBeVisible();
  const more = win.getByText("Read more");
  if (await more.count()) await more.click();
  await check(page, "about this screen");
  await win.getByRole("button", { name: "Close" }).click();
  await expect(win).toBeHidden();
  await expect(q).toBeFocused();
  // The Help button still opens the coach alone.
  await page.getByRole("button", { name: "Help" }).click();
  await expect(page.getByRole("dialog", { name: "AI coach" }).getByRole("heading", { level: 1, name: "AI coach" })).toBeVisible();
});

test("Your to-do: the No SAS Business admin sees the outside steps and ticks them off", async ({ page }) => {
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  await openMore(page);
  await expect(page.getByRole("link", { name: /^Your to-do/ })).toHaveCount(0);
  await sql("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [me.businesses[0].id]);
  await page.reload();
  await page.getByRole("link", { name: /^Your to-do/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your to-do" })).toBeVisible();
  // The phone and desktop runs share the list, so each ticks its own step.
  const title = test.info().project.name === "phone" ? "Have a lawyer review the legal wording" : "Finish the HIPAA paperwork";
  await expect(page.getByRole("region", { name: "Waiting on you" }).getByRole("heading", { name: title })).toBeVisible();
  await check(page, "your to-do");
  await page.getByRole("button", { name: `Mark as done: ${title}` }).click();
  await expect(page.getByRole("region", { name: "Done", exact: true }).getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: `Not done yet: ${title}` }).click();
  await expect(page.getByRole("region", { name: "Waiting on you" }).getByRole("heading", { name: title })).toBeVisible();
});
