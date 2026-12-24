import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, turnOnTwoStep, uid } from "./helpers";

/** Each kind of business sees its own parts of the app and not the others' (owner, 2026-12-24). */
const H = { "x-sas-request": "1" };

async function signUpAs(page: Page, type: RegExp, health = false) {
  const email = `type${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Owner");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Fake Business");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: type }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Finish setup" })).toBeVisible();
  const softwareOffered = await page.getByRole("checkbox", { name: /Software subscriptions/ }).count();
  await page.getByRole("button", { name: "Finish setup" }).click();
  if (health) {
    await turnOnTwoStep(page, email);
    await page.getByRole("link", { name: "Go to your dashboard" }).click();
  }
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const id = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  return { base: `/api/businesses/${id}`, softwareOffered };
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
async function openMore(page: Page) {
  await nav(page).getByRole("link", { name: "More", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Your business" })).toBeVisible();
}
const headings = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 }).allTextContents();

async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const over = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector("main")!.scrollWidth - document.querySelector("main")!.clientWidth));
    expect(over, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("a salon sees no health, gym or software parts; turning one on in Modules brings it in", async ({ page }) => {
  const { base, softwareOffered } = await signUpAs(page, /^Hair salon/);
  expect(softwareOffered).toBe(0);
  await openMore(page);
  const seen = await headings(page);
  for (const title of ["Gyms and studios", "Health care", "Software company"]) expect(seen).not.toContain(title);
  expect(seen).toContain("Selling");

  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Fake Person" } })).json()).id as string;
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Fake Person" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Intake forms" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "SOAP notes" })).toHaveCount(0);

  // A visit: no note to write and no forms to chase.
  const me = (await (await page.request.get("/api/auth/me")).json()).user.id as string;
  const serviceId = (await (await page.request.post(`${base}/services`, { headers: H, data: { name: "Haircut", durationMinutes: 30, priceCents: 4000 } })).json()).id as string;
  const { timezone } = await (await page.request.get(base)).json();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
  const made = await page.request.post(`${base}/appointments`, { headers: H, data: { staffUserId: me, clientId, serviceId, date: today, startMinute: 720, durationMinutes: 30, recurrence: null, allowOutsideHours: true, allowOverlap: true } });
  expect(made.ok(), await made.text()).toBe(true);
  await page.goto(`/schedule?date=${today}`);
  await page.getByRole("button", { name: /Fake Person/ }).first().click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByText(/Haircut/).first()).toBeVisible();
  await expect(panel.getByRole("button", { name: "Write SOAP note" })).toHaveCount(0);
  await expect(panel.getByText(/Forms needed|Intake forms needed/)).toHaveCount(0);

  // Services: the personal training box comes only with a training name.
  await page.goto("/services");
  const box = page.getByRole("checkbox", { name: /This is personal training/ });
  const serviceName = page.getByRole("textbox", { name: /name/i });
  await serviceName.fill("Beard trim");
  await expect(box).toHaveCount(0);
  await serviceName.fill("Personal training session");
  await expect(box).toBeChecked();

  // Modules: sorted by kind of business; a health part turned on shows up.
  await page.goto("/modules");
  await expect(page.getByText("Your business type:")).toBeVisible();
  for (const name of ["Every business", "Health care", "Gyms and studios", "Software company"]) await expect(page.getByRole("group", { name, exact: true })).toBeVisible();
  await page.getByRole("group", { name: "Health care" }).getByRole("checkbox", { name: /Intake forms/ }).check();
  await page.getByRole("group", { name: "Gyms and studios" }).getByRole("checkbox", { name: /Memberships/ }).check();
  await check(page, "modules by kind of business");
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByText("Your tools were saved.")).toBeVisible();
  await openMore(page);
  await expect(page.getByRole("region", { name: "Health care" }).getByRole("link", { name: /^Intake forms/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Gyms and studios" }).getByRole("link", { name: /^Memberships/ })).toBeVisible();
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByRole("heading", { name: "Intake forms" })).toBeVisible();

  // The button puts the usual ones back, and nothing is saved until Save tools.
  await page.goto("/modules");
  const intake = page.getByRole("checkbox", { name: /Intake forms/ });
  await expect(intake).toBeChecked();
  await page.getByRole("button", { name: "Check the usual ones for my type" }).click();
  await expect(page.getByText("The usual ones are checked.")).toBeVisible();
  await expect(intake).not.toBeChecked();
  await page.reload();
  await expect(intake).toBeChecked();

  // Tools turned off take their tab in the main menu with them.
  await page.getByRole("checkbox", { name: /Point of Sale/ }).uncheck();
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByText("Your tools were saved.")).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Sales", exact: true })).toHaveCount(0);
  await expect(nav(page).getByRole("link", { name: "Schedule", exact: true })).toBeVisible();
  await check(page, "modules with a tab gone");
});

test("a gym starts with its own parts, a software company with the subscriptions", async ({ page, browser }) => {
  await signUpAs(page, /^Gym or fitness center/, true);
  await openMore(page);
  const gym = page.getByRole("region", { name: "Gyms and studios" });
  for (const name of [/^Check in members/, /^Group classes/, /^Memberships/, /^Workouts/]) await expect(gym.getByRole("link", { name })).toBeVisible();
  expect(await headings(page)).not.toContain("Software company");

  const other = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage();
  const { softwareOffered } = await signUpAs(other, /^Software company/);
  expect(softwareOffered).toBe(1);
  await openMore(other);
  await expect(other.getByRole("region", { name: "Software company" }).getByRole("link", { name: /^Software subscriptions/ })).toBeVisible();
  const seen = await headings(other);
  for (const title of ["Gyms and studios", "Health care"]) expect(seen).not.toContain(title);
  await expectAccessible(other, "more menu for a software company");
  await other.context().close();
});
