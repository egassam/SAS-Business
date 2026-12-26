import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { clientPhone, plusDays, uid } from "./helpers";
import { H, check } from "./workout-helpers";

/** Lashes, brows and waxing (owner, 2026-12-24): the yearly beauty form and consent, and patch test warnings. Fake data only. */

const snap = async (page: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-beauty-${name}.png`, fullPage: true });
};

test("a lash artist's client fills in the beauty form, and a patch test that's missing or old is a warning only", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  page.on("dialog", (d) => d.accept());
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Artist");
  await page.getByLabel("Email").fill(`lash${uid()}@example.com`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Fake Lash Studio");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "Lashes and brows" }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // The boxes tick themselves by the name; waxing needs no patch test.
  await page.goto("/services");
  await page.getByLabel("Service name").fill("Full leg wax");
  await expect(page.getByRole("checkbox", { name: /This is a lash, brow, waxing or tanning service/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /It needs a patch test first/ })).not.toBeChecked();
  await page.getByLabel("Service name").fill("Volume lash set");
  await expect(page.getByRole("checkbox", { name: /It needs a patch test first/ })).toBeChecked();
  await check(page, "services with the beauty boxes");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByText("Volume lash set was added.")).toBeVisible();

  // Settings: how long a patch test counts, and the wording.
  await page.goto("/more");
  await page.getByRole("region", { name: "Lash, brow and waxing" }).getByRole("link", { name: /^Beauty form and patch tests/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Volume lash set: form and patch test" })).toBeVisible();
  await page.getByLabel("A patch test counts for (months)").fill("30");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Enter 1 to 24 months.")).toBeVisible();
  await page.getByLabel("A patch test counts for (months)").fill("3");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved. Forms already signed keep their wording.")).toBeVisible();
  await check(page, "beauty settings");
  await snap(page, info, "settings");

  // A visit: both warnings, and it's booked all the same.
  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email: `jamie${uid()}@example.com` } })).json()).id as string;
  const services = (await (await page.request.get(`${base}/services`)).json()).services as Array<{ id: string; name: string }>;
  const staff = (await (await page.request.get(`${base}/staff`)).json()).staff[0].id as string;
  const booked = await page.request.post(`${base}/appointments`, { headers: H, data: { staffUserId: staff, clientId, serviceId: services.find((s) => s.name === "Volume lash set")!.id, date: plusDays(today, 2), startMinute: 600, durationMinutes: 60, allowOutsideHours: true, emailClient: false } });
  expect(booked.ok(), await booked.text()).toBe(true);
  const openVisit = async () => {
    await page.goto(`/schedule?date=${plusDays(today, 2)}&view=day`);
    await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ }).click();
    return page.getByRole("dialog", { name: "Jamie Rivera" });
  };
  let dialog = await openVisit();
  await expect(dialog).toContainText("No patch test on record.");
  await expect(dialog).toContainText("Forms needed");
  await check(page, "a visit with patch test warning");
  await snap(page, info, "visit");

  // The client fills in the form on their phone.
  const made = await page.request.post(`${base}/clients/${clientId}/intake/requests`, { headers: H, data: { kinds: ["beauty"], mode: "link" } });
  const token = (await made.json()).token as string;
  const m = await clientPhone(browser, info);
  await m.goto(`/intake#${token}`);
  await expect(m.getByRole("heading", { level: 2, name: "Beauty form" })).toBeVisible();
  await m.getByRole("button", { name: "Sign and send" }).click();
  await expect(m.getByRole("alert")).toContainText("Answer yes or no: a patch test.");
  await check(m, "beauty form with mistakes");
  await m.getByRole("checkbox", { name: "Lash glue or other adhesives" }).check();
  await m.getByRole("group", { name: "Have you ever had a bad reaction to a beauty service?" }).getByRole("radio", { name: "Yes" }).check();
  await m.getByLabel("What happened?").fill("Itchy eyes for a day");
  await m.getByRole("group", { name: "Have you had a patch test, here or somewhere else?" }).getByRole("radio", { name: "Yes" }).check();
  await m.getByLabel("Date of your last patch test").fill(plusDays(today, -200));
  await m.getByRole("group", { name: "Did your skin react to it?" }).getByRole("radio", { name: "No" }).check();
  await m.getByRole("checkbox", { name: /I have read and agree/ }).check();
  await m.getByLabel("Your full name").fill("Jamie Rivera");
  await check(m, "beauty form");
  await snap(m, info, "form");
  await m.getByRole("button", { name: "Sign and send" }).click();
  await expect(m.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeVisible();
  await m.context().close();

  // Their page: what to check first, and the patch test is out of date.
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByText("Allergy: lash glue or adhesives")).toBeVisible();
  const patch = page.getByRole("region", { name: "Patch test", exact: true });
  await expect(patch).toContainText("Out of date");
  await expect(patch).toContainText("(from their form)");
  await check(page, "client with an old patch test");
  await snap(page, info, "client");
  await patch.getByRole("button", { name: "Add a newer patch test" }).click();
  await check(page, "adding a patch test");
  await patch.getByRole("button", { name: "Save patch test" }).click();
  await expect(patch).toContainText("Patch test saved.");
  await expect(patch).toContainText("Counts until");
  await expect(patch).not.toContainText("Out of date");
  dialog = await openVisit();
  await expect(dialog.getByRole("button", { name: "Move or change this visit" })).toBeVisible();
  await expect(dialog).not.toContainText("patch test");
  await expect(dialog).not.toContainText("Forms needed");

  // The signed form.
  await page.goto(`/clients/${clientId}`);
  await page.getByRole("link", { name: "Read the beauty form" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Beauty form and consent" })).toBeVisible();
  await expect(page.getByText("Itchy eyes for a day")).toBeVisible();
  await expect(page.getByText("I will follow the aftercare instructions")).toBeVisible();
  await check(page, "a signed beauty form");
});
