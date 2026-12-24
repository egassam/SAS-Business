import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { mailTo, uid } from "./helpers";
import { H, check, gym, signIn, sql } from "./workout-helpers";

/** Personal training forms (owner, 2026-12-23): the client's intake form and the trainer's form after each visit. Fake data only. */

const shot = async (m: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await m.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png`, fullPage: true });
};
async function ok(page: Page, method: "post" | "put", url: string, data: object) {
  const r = await page.request[method](url, { headers: H, data });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
/** The client's own phone. */
async function phone(browser: Browser, info: TestInfo) {
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const part = () => 1 + Math.floor(Math.random() * 250);
  const address = `10.${part()}.${part()}.${part()}`;
  await context.route("**/api/**", (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": address } }));
  const m = await context.newPage();
  m.setDefaultTimeout(15_000);
  return m;
}
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

test("the client fills in the personal training form, and a yes warns the trainer", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  const { clientId, base } = await gym(page);

  // The owner marks a service as personal training once: ticked by its name, or by hand.
  await page.goto("/services");
  await page.getByLabel("Service name").fill("Personal training");
  const box = page.getByRole("checkbox", { name: /This is personal training/ });
  await expect(box).toBeChecked();
  await page.getByLabel("Service name").fill("Hour with Sam");
  await expect(box).not.toBeChecked();
  await box.check();
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByText("Hour with Sam was added.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Hour with Sam" })).toContainText("training forms");
  await check(page, "services with training forms");
  const service = (await (await page.request.get(`${base}/services`)).json()).services.find((s: { name: string }) => s.name === "Hour with Sam");
  const me = (await (await page.request.get("/api/auth/me")).json()).user.id as string;
  await ok(page, "post", `${base}/appointments`, { staffUserId: me, clientId, serviceId: service.id, date: today(), startMinute: 1380, durationMinutes: 30, recurrence: null, allowOutsideHours: true });

  // The owner's settings have the wording training clients agree to; the notice box is on.
  await page.goto("/intake-settings");
  await expect(page.getByLabel("Personal training consent wording")).toHaveValue(/exercise has risks/);
  await page.getByRole("checkbox", { name: /Notice of Privacy Practices/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await check(page, "intake settings with training");

  // The client page asks for the training forms only.
  await page.goto(`/clients/${clientId}`);
  const section = page.getByRole("region", { name: "Intake forms" });
  await expect(section.getByRole("checkbox", { name: "Personal training form" })).toBeChecked();
  await expect(section.getByRole("checkbox", { name: "Personal training consent" })).toBeChecked();
  await expect(section.getByRole("checkbox", { name: "Consent to treatment" })).not.toBeChecked();
  await expect(section.getByRole("checkbox", { name: "Health history" })).not.toBeChecked();
  await expect(section.getByRole("listitem").filter({ hasText: "Personal training form" }).first()).toContainText("Needed");
  await section.getByRole("button", { name: "Get a link" }).click();
  const link = await section.getByLabel(/^Link for the client/).inputValue();

  const m = await phone(browser, info);
  await m.goto(new URL(link).pathname + new URL(link).hash);
  await expect(m.getByRole("heading", { name: "Personal training", exact: true })).toBeVisible();
  await expect(m.getByRole("heading", { name: "Health history" })).toHaveCount(0);
  await m.getByRole("button", { name: "Sign and send" }).click();
  await expect(m.getByRole("alert").filter({ hasText: "Please check these" })).toBeFocused();
  await expect(m.getByRole("link", { name: "Choose at least one goal." })).toBeVisible();
  await check(m, "training intake with problems");

  await m.getByLabel(/^Date of birth/).fill("1990-05-05");
  await m.getByLabel("Emergency contact's name").fill("Sam Rivera");
  await m.getByLabel("Emergency contact's phone").fill("555-010-0199");
  await m.getByLabel("Get stronger").check();
  await m.getByLabel("New to it").check();
  await m.getByLabel("1 or 2 days a week").check();
  for (const q of await m.getByRole("group", { name: /^(Has a doctor ever|Do you |Has a doctor told)/ }).all()) await q.getByLabel("No", { exact: true }).check();
  await m.getByRole("group", { name: /chest pain/ }).getByLabel("Yes").check();
  await m.getByLabel("Tell us a little about each yes").fill("Once last winter, seen by a doctor.");
  await m.getByRole("combobox", { name: "Area" }).selectOption({ label: "Left knee" });
  await m.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Past injury" });
  await m.getByRole("button", { name: "Add mark" }).click();
  await expect(m.getByRole("button", { name: "Remove Past injury, left knee" })).toBeVisible();
  await expect(m.getByText(/massage therap/)).toHaveCount(0);
  await expect(m.getByText(/exercise has risks/)).toBeVisible();
  await m.getByRole("checkbox", { name: "I have read and agree to the above." }).check();
  await m.getByRole("checkbox", { name: /I received .* Notice of Privacy Practices/ }).check();
  await m.getByLabel(/^Your full name/).fill("Jamie Rivera");
  await check(m, "training intake filled in");
  await shot(m, info, "training-intake");
  await m.getByRole("button", { name: "Sign and send" }).click();
  await expect(m.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeVisible();
  await m.context().close();

  await page.reload();
  await expect(section.getByText("Check before training:")).toBeVisible();
  await expect(section.getByText("Chest pain")).toBeVisible();
  await check(page, "client page with the training form");
  await section.getByRole("link", { name: /Personal training consent ·/ }).click();
  await expect(page.getByText("Agreed to the above.")).toBeVisible();
  await expect(page.getByText("Confirmed receiving the Notice of Privacy Practices.")).toBeVisible();
  await check(page, "signed training consent");
  await page.goto(`/clients/${clientId}`);
  await section.getByRole("link", { name: "Read the personal training form" }).click();
  await expect(page.getByRole("heading", { name: "Personal training form" })).toBeVisible();
  await expect(page.getByText("Chest pain")).toBeVisible();
  await expect(page.getByText(/Past injury: Left knee/)).toBeVisible();
  await check(page, "signed training form");
  await shot(page, info, "training-signed");
});

test("the trainer fills in the visit form, and the client sees the exercises and next steps", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  const { clientId, base, email, businessId } = await gym(page);
  const slug = `tf-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET booking_slug = $2, portal_enabled = true, notes_due_from = DATE '2020-01-01' WHERE id = $1", [businessId, slug]);
  await ok(page, "put", `${base}/fitness`, { on: true });
  await ok(page, "post", `${base}/fitness/exercises/starter`, {});
  const { id: serviceId } = await ok(page, "post", `${base}/services`, { name: "Personal training", durationMinutes: 60, priceCents: 7000 });
  const me = (await (await page.request.get("/api/auth/me")).json()).user.id as string;
  await ok(page, "post", `${base}/appointments`, { staffUserId: me, clientId, serviceId, date: today(), startMinute: 0, durationMinutes: 60, recurrence: null, allowOutsideHours: true });

  // On the home screen, the visit waits for its form (not a SOAP note), and it opens from the schedule too.
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Notes to finish (1)" }).getByRole("button", { name: /^Fill in visit form for Jamie Rivera/ })).toBeVisible();
  await page.goto(`/schedule?date=${today()}&view=day`);
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Write SOAP note" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Fill in visit form" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Training visit" })).toBeVisible();
  await page.getByLabel("Add an exercise").selectOption({ label: "Leg press" });
  await page.getByRole("button", { name: "Add exercise" }).click();
  const press = page.getByRole("region", { name: "Leg press" });
  await press.getByLabel("Weight (pounds), Leg press, set 1").fill("85.5");
  await press.getByLabel("Reps, Leg press, set 1").fill("10");
  await expect(press.getByLabel("Done, Leg press, set 1")).toBeChecked();
  await press.getByRole("button", { name: "Add a set to Leg press" }).click();
  await press.getByRole("button", { name: "Add a set to Leg press" }).click();
  await expect(press.getByLabel("Reps, Leg press, set 2")).toHaveValue("10");
  await press.getByLabel("Done, Leg press, set 2").check();
  await page.getByLabel("Add an exercise").selectOption({ label: "Something else" });
  await page.getByLabel(/^Name/).fill("Sled push");
  await page.getByLabel("What to write down").selectOption("reps");
  await page.getByLabel(/^Name/).press("Enter");
  await page.getByLabel("Reps, Sled push, set 1").fill("6");
  await page.getByRole("group", { name: "Energy" }).getByLabel("Good").check();
  await page.getByRole("group", { name: "Effort" }).getByLabel("7", { exact: true }).check();
  await page.getByRole("group", { name: "Form", exact: true }).getByLabel("Getting there").check();
  await page.getByLabel("Yes, pain").check();
  await page.getByRole("combobox", { name: "Area" }).selectOption({ label: "Left knee" });
  await page.getByRole("button", { name: "Add mark" }).click();
  await page.getByLabel(/^Plan for next time/).fill("Add 5 pounds to the leg press");
  await page.getByLabel(/^Homework/).fill("Walk 20 minutes twice");
  await page.getByRole("button", { name: "Add weight or measurements" }).click();
  await page.getByLabel("Body weight (lb)").fill("180");
  await page.getByLabel(/^Notes about this visit/).fill("Private words for the team");
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await check(page, "visit form");
  await shot(page, info, "visit-form");
  if (process.env.SCREENSHOT_DIR) await page.getByRole("region", { name: "Exercises done" }).screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-visit-exercises.png` });

  // Kept as typed.
  await page.reload();
  await expect(page.getByLabel("Weight (pounds), Leg press, set 1")).toHaveValue("85.5");
  await page.getByRole("button", { name: "Finish and lock" }).click();
  const confirm = page.getByRole("alert").filter({ hasText: "Finish this form?" });
  await expect(confirm).toContainText("1 set isn't marked done and will be left out.");
  await confirm.getByRole("button", { name: "Yes, finish it" }).click();
  await expect(confirm).toContainText("18 or older");
  await confirm.getByRole("button", { name: "Not yet" }).click();
  await page.getByRole("checkbox", { name: /Jamie is 18 or older/ }).check();
  await page.getByRole("button", { name: "Finish and lock" }).click();
  await check(page, "finishing the visit form");
  await page.getByRole("button", { name: "Yes, finish it" }).click();
  await expect(page.getByText(/^Form finished\. Jamie can see/)).toBeVisible();
  const done = page.getByRole("article", { name: "Visit form" });
  await expect(done).toContainText("Leg press: 85.5 lb × 10, 85.5 lb × 10");
  await expect(done).toContainText("7 of 10");
  await page.getByLabel(/^Add to this form/).fill("Also stretched");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("region", { name: "Added later" })).toContainText("Also stretched");
  await check(page, "finished visit form");
  await shot(page, info, "visit-finished");

  // In Workouts, on the schedule and on the client page; the next form starts with it.
  await page.goto(`/workouts/people/${clientId}`);
  await expect(page.getByText(/85\.5 lb × 10/).first()).toBeVisible();
  await page.goto(`/schedule?date=${today()}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera.*Visit form done/ })).toBeVisible();
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByRole("region", { name: "Training visits" })).toContainText("Finished");
  await page.getByRole("button", { name: "New visit form (not linked to a visit)" }).click();
  const before = page.getByRole("region", { name: "Before you start" });
  await expect(before).toContainText("Add 5 pounds to the leg press");
  await expect(before).toContainText("Left knee");
  await expect(page.getByLabel("Weight (pounds), Leg press, set 1")).toHaveValue("85.5");
  await check(page, "next visit form");
  await page.getByRole("button", { name: "Delete draft" }).click();
  await expect(page).toHaveURL(new RegExp(`/clients/${clientId}$`));

  // The client: exercises, plan and homework in the portal and in Workouts, and nothing else.
  const m = await phone(browser, info);
  await m.goto(`/portal/${slug}`);
  await signIn(m, email);
  expect(mailTo(email).join("")).not.toContain("leg press");
  const card = m.getByRole("region", { name: "From your trainer" });
  await expect(card).toContainText("Add 5 pounds to the leg press");
  await expect(card).toContainText("Walk 20 minutes twice");
  await expect(card).toContainText("Leg press: 85.5 lb × 10, 85.5 lb × 10");
  await expect(m.getByText("Private words")).toHaveCount(0);
  await expect(m.getByRole("region", { name: "Forms to fill in" })).toContainText("Personal training form");
  await check(m, "portal with the trainer's plan");
  await shot(m, info, "portal-training");
  await m.getByRole("button", { name: "Open workouts" }).click();
  await expect(m).toHaveURL(/\/workout\//);
  await expect(m.getByRole("region", { name: "From your trainer" })).toContainText("Walk 20 minutes twice");
  await check(m, "workouts with the trainer's plan");
  await m.context().close();
});
