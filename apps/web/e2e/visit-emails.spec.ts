import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays, uid } from "./helpers";

/**
 * The client is emailed when the business books, moves or cancels in the app (owner, 2026-12-21: "This is a big
 * mistake that could cost business so make sure it never happens again"). Fake data only.
 */

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`))
    .map((m) => m.replace(/=\r?\n/g, ""));

test("booking, moving and cancelling in the app email the client, and say so", async ({ page }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id as string}`;
  const H = { "x-sas-request": "1" };
  const clientEmail = `jamie.visit.${info.project.name}.${uid()}@example.com`;
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const day = plusDays(today, 3);

  // A client with no email address: booking says the client wasn't emailed, and why.
  const morgan = await page.request.post(`${base}/clients`, { headers: H, data: { name: "Morgan Lee" } });
  expect(morgan.ok()).toBeTruthy();
  await page.goto("/schedule/new");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Morgan Lee" });
  const box = page.getByRole("checkbox", { name: /Email the client a confirmation/ });
  await expect(box).toBeChecked();
  await expectAccessible(page, "new appointment with the email box");
  await page.getByLabel("Date", { exact: true }).fill(plusDays(today, 2));
  await page.getByLabel("Start time").fill("09:00");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await expect(page.getByText("The client wasn't emailed: there's no email address on their page.")).toBeVisible();
  await expectAccessible(page, "booked, no email address");

  // Email set up (the local test mail server), and a client with an address.
  const saved = await page.request.put(`${base}/email/settings`, {
    headers: H,
    data: { host: "127.0.0.1", port: 2526, secure: false, user: "owner@example.com", password: "test-password", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  expect((await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email: clientEmail } })).ok()).toBeTruthy();

  // Book: emailed, and the schedule says so.
  await page.goto("/schedule/new");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Jamie Rivera" });
  await page.getByLabel("Date", { exact: true }).fill(day);
  await page.getByLabel("Start time").fill("10:00");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(clientEmail).filter((m) => m.includes("Your appointment is booked for")).length).toBe(1);

  // Move it: the box is on; the client hears of the new time.
  await page.goto(`/schedule?date=${day}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ }).click();
  let dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await dialog.getByRole("button", { name: "Move or change this visit" }).click();
  await expect(dialog.getByRole("checkbox", { name: /Email the client/ })).toBeChecked();
  await expectAccessible(page, "move with the email box");
  await dialog.getByLabel("New start time").fill("11:00");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Visit moved. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(clientEmail).filter((m) => m.includes("Your appointment is now on")).length).toBe(1);

  // The same visit, later and a longer service, in one step (owner, 2026-12-25).
  await page.getByRole("button", { name: /11:00 AM – 12:00 PM\s*Jamie Rivera/ }).click();
  dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await dialog.getByRole("button", { name: "Move or change this visit" }).click();
  await dialog.getByLabel("New start time").fill("13:00");
  await dialog.getByLabel("Service", { exact: true }).selectOption({ label: "90-minute massage" });
  await expect(dialog.getByLabel("Length", { exact: true })).toHaveValue("90");
  await expectAccessible(page, "move to a longer service");
  if (process.env.SCREENSHOT_DIR) await dialog.getByLabel("Service", { exact: true }).scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-change-service.png` }));
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Visit changed. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(clientEmail).filter((m) => m.includes("Your visit is now 90 minutes.")).length).toBe(1);

  // Cancel it, unchecked: not emailed, and it says so.
  await page.getByRole("button", { name: /1:00 PM – 2:30 PM\s*Jamie Rivera/ }).click();
  dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await dialog.getByRole("button", { name: "Cancel this visit" }).click();
  await dialog.getByRole("checkbox", { name: /Email the client/ }).uncheck();
  await expectAccessible(page, "cancel with the email box");
  await dialog.getByRole("button", { name: /^Cancel visit on/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Visit cancelled." })).toBeVisible();
  expect(mailTo(clientEmail).filter((m) => m.includes("is cancelled"))).toHaveLength(0);
});
