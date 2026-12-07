import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const portalCodes = (to: string) =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => /^Subject: (\d{6}) is your sign-in code/m.exec(m)?.[1])
    .filter((c): c is string => !!c);

async function noHorizontalScroll(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
}

test("client portal: the owner turns it on; a client signs in with an emailed code, sees their visit, opens it to change, and saves their emails", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const clientEmail = `jamie.${uid()}@example.com`;
  const slug = `portal-${info.project.name}-${uid()}`;

  // A client with an email and a visit next week.
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByLabel("Email (optional)").fill(clientEmail);
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Jamie Rivera", date: plusDays(today, 7), time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // The owner turns the portal on (online booking stays off: hours aren't set yet).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Online booking/ }).click();
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByRole("checkbox", { name: /Turn on the client portal/ }).check();
  await expectAccessible(page, "online booking settings, portal on");
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The client portal is on." })).toBeVisible();
  await expect(page.getByRole("link", { name: `${new URL(page.url()).origin}/portal/${slug}` })).toBeVisible();

  // The client, on their own phone or computer.
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.goto(`/portal/${slug}`);
  await expect(client.getByRole("heading", { level: 1, name: "Healing Hands Massage" })).toBeVisible();
  await expectAccessible(client, "portal sign in");
  await noHorizontalScroll(client);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect(client.getByLabel("Email")).toHaveAccessibleDescription(/Enter your email address/);
  await client.getByLabel("Email").fill(clientEmail);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect(client.getByRole("status").filter({ hasText: "we've sent a 6-digit code" })).toBeVisible();
  await expectAccessible(client, "portal code sent");
  await expect.poll(() => portalCodes(clientEmail).length, { timeout: 10_000 }).toBe(1);
  const code = portalCodes(clientEmail)[0]!;
  await client.getByLabel("6-digit code").fill(code === "000000" ? "111111" : "000000");
  await client.getByRole("button", { name: "Sign in" }).click();
  await expect(client.getByRole("alert")).toContainText("That code didn't work");
  await client.getByLabel("6-digit code").fill(code);
  await client.getByRole("button", { name: "Sign in" }).click();

  // Signed in: their visit, forms due, contact choices.
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();
  const upcoming = client.getByRole("region", { name: "Upcoming appointments" });
  await expect(upcoming).toContainText("10:00 AM");
  await expect(upcoming).toContainText("with Casey");
  await expect(upcoming).toContainText("Online booking isn't open yet");
  await expect(client.getByRole("region", { name: "Forms to fill in" })).toContainText("Health history and Consent");
  await expectAccessible(client, "portal signed in");
  if (process.env.SCREENSHOT_DIR) await client.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-portal.png`, fullPage: true });
  await noHorizontalScroll(client);

  const contact = client.getByRole("form", { name: "Your contact details and emails" });
  await contact.getByLabel("Phone").fill("555-010-0303");
  await contact.getByRole("checkbox", { name: "Specials and news by email" }).uncheck();
  await contact.getByRole("button", { name: "Save" }).click();
  await expect(contact.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  // "Change or cancel" opens the same page as the email link, with a way back.
  await upcoming.getByRole("button", { name: /Change or cancel/ }).click();
  await expect(client).toHaveURL(/\/visit#/);
  await expect(client.getByText("10:00 AM").first()).toBeVisible();
  await client.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();
  await expect(client.getByLabel("Phone")).toHaveValue("555-010-0303");

  // The business sees the new phone number.
  await page.goto("/clients");
  await expect(page.getByRole("link", { name: /Jamie Rivera/ })).toContainText("555-010-0303");

  await client.getByRole("button", { name: "Sign out" }).click();
  await expect(client.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await context.close();
});
