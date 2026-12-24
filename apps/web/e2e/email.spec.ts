import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`));

test("sets up email, sends a test, and a reminder goes out on its own", async ({ page }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(120_000);
  const { email } = await massagePractice(page);
  const clientEmail = `jamie.${info.project.name}.${uid()}@example.com`;

  // A client with an email, booked tomorrow.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients", exact: true }).click();
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByLabel("Email (optional)").fill(clientEmail);
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Jamie Rivera", date: plusDays(today, 1), time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Email setup with the "Other" choice pointing at the local test mail server.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Email and reminders/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Email and reminders" })).toBeVisible();
  await expect(page.getByText(/App passwords/)).toBeVisible(); // Gmail steps shown first
  await expectAccessible(page, "email setup");
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("test-password");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByLabel("Phone number for changes (optional)").fill("(555) 010-0000");
  // Texts only (owner, 2026-12-08): client emails say "text", not "call".
  const via = page.getByRole("group", { name: "Clients can reach you at that number by" });
  await expect(via.getByRole("radio", { name: "Call", exact: true })).toBeChecked();
  await via.getByRole("radio", { name: "Text only" }).check();
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();
  await expect(via.getByRole("radio", { name: "Text only" })).toBeChecked();

  await page.getByLabel("Send the test to").fill(email);
  await page.getByRole("button", { name: "Send test email" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Test email sent to ${email}` })).toBeVisible();
  expect(mailTo(email).filter((m) => m.includes("No SAS Business test email"))).toHaveLength(1);

  // Turn reminders on, 3 days before: tomorrow's visit is due, so it is sent within seconds.
  await page.getByRole("checkbox", { name: /Send reminder emails/ }).check();
  await page.getByLabel("When to send").selectOption("72");
  await page.getByRole("button", { name: "Save reminder settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();
  await expect.poll(() => mailTo(clientEmail).length, { timeout: 30_000 }).toBe(1);
  const reminder = mailTo(clientEmail)[0]!;
  expect(reminder).toContain("Hi Jamie");
  expect(reminder).toContain("10:00 AM");
  expect(reminder).toContain("(555) 010-0000");
  expect(reminder).toMatch(/text \(555\) 010-0000/);
  expect(reminder).not.toMatch(/call \(555\) 010-0000/i);
  expect(reminder).not.toMatch(/massage service|SOAP|60-minute/i);

  await page.reload();
  await expect(page.getByText(/Reminder to Jamie Rivera/)).toBeVisible();
  await expectAccessible(page, "email log");
});

test("Amazon SES signs in with its own SMTP user name", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/email");
  await expect(page.getByRole("heading", { level: 1, name: "Email and reminders" })).toBeVisible();
  await page.getByRole("radio", { name: "Amazon SES" }).check();
  await expect(page.getByText(/IAM SMTP credentials/)).toBeVisible();
  await page.getByRole("textbox", { name: "Email address" }).fill("info@example.com");
  // A send-only address: nobody reads replies, so client emails say to call.
  const replies = page.getByRole("checkbox", { name: /I read replies sent to this address/ });
  await expect(replies).toBeChecked();
  await expect(replies).toHaveAccessibleDescription(/ask clients to call instead of replying/);
  await replies.uncheck();
  await page.getByRole("textbox", { name: "SMTP user name" }).fill("AKIAEXAMPLEONLY00000");
  await page.getByLabel("SMTP password").fill("fake-smtp-password");
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await expectAccessible(page, "email setup, Amazon SES");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("radio", { name: "Amazon SES" })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "SMTP user name" })).toHaveValue("AKIAEXAMPLEONLY00000");
  await expect(page.getByLabel("SMTP password")).toHaveAttribute("type", "password");
  await expect(page.getByRole("checkbox", { name: /I read replies sent to this address/ })).not.toBeChecked();
});
