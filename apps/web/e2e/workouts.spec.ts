import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, mailTo, massagePractice, uid } from "./helpers";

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
const H = { "x-sas-request": "1" };

/** A practice with workouts on, the app's list added, and a client. */
async function gym(page: Page) {
  await massagePractice(page);
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const business = await (await page.request.get(base)).json();
  const modules = (business.business ?? business).modules as string[];
  expect((await page.request.put(`${base}/modules`, { headers: H, data: { modules, menuOff: ["insurance"] } })).ok()).toBe(true);
  // Online, the app's own address is always known; the test server has none.
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = 'https://app.example.com' WHERE id = $1", [businessId]);
  await db.end();
  const email = `member${uid()}@example.com`;
  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email } })).json()).id as string;
  return { base, email, clientId };
}

/** Signs a phone in with the emailed code. */
async function signIn(m: Page, email: string) {
  await m.getByLabel("Email").fill(email);
  await m.getByRole("button", { name: "Email me a code" }).click();
  await expect(m.getByLabel("6-digit code")).toBeFocused();
  const code = () => mailTo(email).map((x) => /^Subject: (\d{6}) is your sign-in code/m.exec(x)?.[1]).filter(Boolean).at(-1);
  await expect.poll(code).toBeTruthy();
  await m.getByLabel("6-digit code").fill(code()!);
  await m.getByRole("button", { name: "Sign in" }).click();
}

test("workouts: the owner turns it on, adds machines and prints signs; a member scans, signs in, logs, and says it hurts", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  // A missing button fails in seconds, not at the end of the test.
  page.setDefaultTimeout(15_000);
  const { base, email, clientId } = await gym(page);
  await page.goto("/more");
  await page.getByRole("link", { name: /^Workouts/ }).click();
  await check(page, "workouts, off");
  await page.getByRole("button", { name: "Turn on workouts" }).click();
  await page.getByRole("button", { name: "Add the app's exercise list" }).click();
  await expect(page.getByText(/exercises added/)).toBeVisible();
  await check(page, "workouts, the list");

  // Add one of their own; a bad video link is caught.
  await page.getByRole("link", { name: "Add an exercise" }).click();
  await page.getByRole("button", { name: "Add exercise" }).click();
  await expect(page.getByText("Enter the exercise's name.")).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Sled push");
  await page.getByLabel("Video link (optional)").fill("not a link");
  await page.getByRole("button", { name: "Add exercise" }).click();
  await expect(page.getByText(/starting with https/)).toBeVisible();
  await check(page, "add an exercise");
  await page.getByLabel("Video link (optional)").fill("https://youtu.be/abc");
  await page.getByLabel("How to do it").fill("Lean in.\nDrive with your legs.");
  await page.getByRole("group", { name: "Parts of the body it loads" }).getByRole("checkbox", { name: "Knees" }).check();
  await page.getByRole("checkbox", { name: "Leg curl" }).check();
  await page.getByRole("checkbox", { name: "Leg extension" }).check();
  await page.getByRole("button", { name: "Add exercise" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sled push" })).toBeVisible();
  await page.getByLabel("Choose a photo").setInputFiles({ name: "sled.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await expect(page.getByText("Photo saved.")).toBeVisible();

  await page.goto("/workouts/signs");
  await page.getByRole("button", { name: "Choose none" }).click();
  await page.getByRole("checkbox", { name: "Sled push" }).check();
  await expect(page.getByRole("button", { name: "Print 1 sign" })).toBeVisible();
  await check(page, "machine signs");
  const path = new URL(`https://${await page.locator(".member-card code").innerText()}`).pathname;

  // The client's page: a trainer lets them log without a membership.
  await page.goto(`/clients/${clientId}`);
  const trainers = page.getByRole("region", { name: "Trainers" });
  await trainers.getByRole("checkbox", { name: "Casey Therapist (you)" }).check();
  await expect(trainers.getByText("Casey Therapist is now Jamie's trainer.")).toBeVisible();
  await check(page, "client page with trainers");

  // Jamie's phone.
  const phone = await browser.newContext({ ...info.project.use });
  const m = await phone.newPage();
  m.setDefaultTimeout(15_000);
  await m.goto(path);
  await expect(m.getByText("Drive with your legs.")).toBeVisible();
  await check(m, "machine page, signed out");
  await m.getByRole("button", { name: "Report it broken" }).click();
  await m.getByLabel("What's wrong? (optional)").fill("The strap is torn");
  await check(m, "report broken");
  await m.getByRole("button", { name: "Tell the team" }).click();
  await expect(m.getByText("Thank you. The team has been told.")).toBeVisible();
  await signIn(m, email);
  await expect(m.getByText("You haven't done this one yet.")).toBeVisible();

  const form = m.getByRole("form", { name: "Log a set" });
  await form.getByRole("button", { name: "Save set" }).click();
  await expect(form.getByRole("alert")).toContainText("Enter the weight");
  await form.getByLabel("Weight (pounds)").fill("90");
  await form.getByLabel("Reps").fill("8");
  await form.getByRole("button", { name: "Save set" }).click();
  const sets = m.getByRole("list", { name: "Today's sets" });
  await expect(sets).toContainText("Set 1: 90 lb × 8");
  await expect(sets.getByText("(on this phone)")).toHaveCount(0);

  // No signal: kept on the phone, sent when it's back, and only once.
  await phone.setOffline(true);
  await form.getByRole("button", { name: "Save set" }).click();
  await expect(sets.getByRole("listitem")).toHaveCount(2);
  await expect(m.getByText(/One entry is saved on this phone/)).toBeVisible();
  await check(m, "logging with no signal");
  await phone.setOffline(false);
  await expect(m.getByText(/saved on this phone/)).toHaveCount(0);
  await m.reload();
  await expect(sets.getByRole("listitem")).toHaveCount(2);
  await sets.getByRole("button", { name: "Remove set 2" }).click();
  await expect(sets.getByRole("listitem")).toHaveCount(1);

  // This hurts: the advice first, and only the swap that doesn't load the knee.
  await m.getByRole("button", { name: "This hurts" }).click();
  await m.getByRole("button", { name: "Tell my trainer and show a swap" }).click();
  await expect(m.getByText("Choose where it hurts.")).toBeVisible();
  await check(m, "this hurts");
  await m.getByLabel("Where does it hurt?").selectOption({ label: "Left knee" });
  await m.getByRole("button", { name: "Tell my trainer and show a swap" }).click();
  await expect(m.getByText(/Stop this exercise now/)).toBeVisible();
  const swaps = m.getByRole("region", { name: "Try something else" });
  await expect(swaps.getByRole("link")).toHaveText(["Leg curl"]);
  await check(m, "a swap");
  await swaps.getByRole("link", { name: "Leg curl" }).click();
  await expect(m.getByRole("heading", { level: 1, name: "Leg curl" })).toBeVisible();
  await m.getByRole("link", { name: "All exercises" }).click();
  await expect(m.getByRole("region", { name: "Your workouts" })).toContainText("Sled push: 90 lb × 8");
  await check(m, "the member's exercises and workouts");

  // The team hears about both.
  await page.goto("/");
  const card = page.getByRole("region", { name: "Workouts" });
  await expect(card).toContainText("Someone said an exercise hurts");
  await expect(card).toContainText("One machine is reported broken");
  await check(page, "home with workouts");
  await card.getByRole("link", { name: "Open workouts" }).click();
  await expect(page.getByText(/Left knee, on Sled push/)).toBeVisible();
  await expect(page.getByText(/The strap is torn/)).toBeVisible();
  await check(page, "workouts with reports");
  await page.getByRole("button", { name: /^Mark fixed/ }).click();
  await expect(page.getByText("Sled push is marked fixed.")).toBeVisible();
  await page.getByRole("region", { name: "This hurts" }).getByRole("link", { name: "Jamie Rivera" }).click();
  await expect(page.getByText("90 lb × 8")).toBeVisible();
  await check(page, "a person's workouts");
  await page.goto("/workouts");
  await page.getByRole("button", { name: /^Mark handled/ }).click();
  await expect(page.getByRole("heading", { name: "This hurts" })).toHaveCount(0);

  // Without a trainer or a membership: look only.
  expect((await page.request.put(`${base}/fitness/clients/${clientId}/trainers`, { headers: H, data: { trainers: [] } })).ok()).toBe(true);
  await m.goto(path);
  await expect(m.getByText(/You can look at your workouts but not add to them/)).toBeVisible();
  await check(m, "look only");
  await m.getByRole("button", { name: "Sign out" }).click();
  await expect(m.getByText("You're signed out on this phone.")).toBeVisible();
  expect(await m.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sas-workout-queue")))).toEqual([]);
  await phone.close();
});

test("programs: ready-made, an AI draft, given to a client and changed for them; the trainer logs a session; the client sees what's next", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const { base, email, clientId } = await gym(page);
  expect((await page.request.put(`${base}/fitness`, { headers: H, data: { on: true } })).ok()).toBe(true);
  expect((await page.request.post(`${base}/fitness/exercises/starter`, { headers: H, data: {} })).ok()).toBe(true);
  await page.goto("/workouts");
  await page.getByRole("link", { name: "Open programs" }).click();
  await page.getByRole("button", { name: "Add the ready-made programs" }).click();
  await expect(page.getByText("4 ready-made programs added.")).toBeVisible();
  await check(page, "programs");

  await page.getByRole("link", { name: "Make a program" }).click();
  await page.getByLabel("Days a week").selectOption("2");
  await page.getByRole("button", { name: "Write a draft" }).click();
  await expect(page.getByText(/Here's a draft. Check every day/)).toBeVisible();
  await expect(page.getByRole("group", { name: "Day 2" })).toBeVisible();
  await check(page, "a program draft");
  await page.getByLabel("Program name").fill("");
  await page.getByRole("button", { name: "Save program" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter the program's name.");
  await page.getByLabel("Program name").fill("Our own plan");
  await page.getByRole("button", { name: "Save program" }).click();
  await expect(page.getByRole("link", { name: "Our own plan" })).toBeVisible();

  await page.goto(`/workouts/people/${clientId}`);
  await page.getByLabel("Give a program").selectOption({ label: "First month, 2 days a week" });
  await page.getByRole("button", { name: "Give program" }).click();
  await expect(page.getByText("They'll see it on their phone.")).toBeVisible();
  await page.getByRole("button", { name: "Change it for this person" }).click();
  const day1 = page.getByRole("group", { name: "Day 1" });
  await day1.getByRole("button", { name: "Move up Leg press" }).click();
  await day1.getByRole("group", { name: "Leg press" }).getByLabel("Tip (optional)").fill("Go slow");
  await check(page, "changing a person's program");
  await page.getByRole("button", { name: "Save for this person" }).click();
  await expect(page.getByText("Saved for this person.")).toBeVisible();

  await page.getByRole("button", { name: "Log a session" }).click();
  await page.getByLabel("Exercise", { exact: true }).selectOption({ label: "Leg press" });
  await expect(page.getByText(/2 sets of 10 to 12 reps. Go slow/)).toBeVisible();
  const form = page.getByRole("form", { name: "Log a set" });
  await form.getByLabel("Weight (pounds)").fill("100");
  await form.getByLabel("Reps").fill("12");
  await form.getByRole("button", { name: "Save set" }).click();
  await expect(page.getByText("Set 1 saved: 100 lb × 12.")).toBeVisible();
  await check(page, "logging a session");

  // No membership: the program is what lets them in.
  const link = new URL((await (await page.request.get(`${base}/fitness`)).json()).link).pathname;
  const phone = await browser.newContext({ ...info.project.use });
  const m = await phone.newPage();
  m.setDefaultTimeout(15_000);
  await m.goto(link);
  await signIn(m, email);
  const program = m.getByRole("region", { name: "First month, 2 days a week" });
  await expect(program.getByRole("heading", { name: "Today: Day 1" })).toBeVisible();
  await expect(program.getByRole("listitem").first()).toContainText("Leg press: 2 sets of 10 to 12 reps (1 done)");
  await check(m, "the member's program");
  await program.getByRole("link", { name: "Leg press" }).click();
  await expect(m.getByText(/Your program: 2 sets of 10 to 12 reps. Go slow/)).toBeVisible();
  await expect(m.getByText("Next in your program:")).toContainText("Exercise bike");
  await phone.close();
});

test("a workout address that doesn't exist says so", async ({ page }) => {
  await page.goto(`/workout/${randomUUID().slice(0, 8)}`);
  await expect(page.getByRole("alert")).toContainText("isn't available");
  await expectAccessible(page, "unknown workout page");
});
