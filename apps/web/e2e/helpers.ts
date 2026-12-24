import AxeBuilder from "@axe-core/playwright";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

export async function expectAccessible(page: Page, label: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(
      results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
      `${label} (${scheme}) accessibility violations`,
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** A short random tag that keeps test emails and web addresses unique when tests run side by side. */
export const uid = () => randomBytes(5).toString("hex");

export const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// Two-step sign-in codes arrive by email: the test mail server (start-api.mjs) saves each message in e2e/.mail.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
function codesTo(to: string): string[] {
  let files: string[] = [];
  try {
    files = readdirSync(mailDir).sort((a, b) => parseInt(a) - parseInt(b));
  } catch {
    return [];
  }
  return files
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => /^Subject: (\d{6}) is your No SAS Business code/m.exec(m)?.[1])
    .filter((c): c is string => !!c);
}

/** Every email the test mail server got for this address, oldest first (long lines joined). */
export const mailTo = (address: string): string[] =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`))
    .map((m) => m.replace(/=\r?\n/g, ""));

/**
 * The newest two-step code emailed to this address, after `send` (which asks for one). When no new
 * email comes (a code was sent moments ago and is still unused), the last one still works.
 */
export async function emailedCode(to: string, send?: () => Promise<unknown>): Promise<string> {
  const before = codesTo(to).length;
  if (send) await send();
  for (let i = 0; i < 50 && codesTo(to).length <= before; i++) await new Promise((r) => setTimeout(r, 100));
  const code = codesTo(to).at(-1);
  if (!code) throw new Error(`no code was emailed to ${to}`);
  return code;
}

/** "Confirm it's you": asks for an emailed code and types it in. */
export async function fillEmailedCode(scope: Page | Locator, to: string) {
  const code = await emailedCode(to, () => scope.getByRole("button", { name: /Email me a (new )?code/ }).click());
  await scope.getByLabel("Two-step code").fill(code);
}

/** Signs in through the API with the password and the emailed code. */
export async function apiSignIn(request: APIRequestContext, email: string, password: string) {
  const headers = { "x-sas-request": "1" };
  const code = await emailedCode(email, () => request.post("/api/auth/login", { headers, data: { email, password } }));
  return request.post("/api/auth/login", { headers, data: { email, password, code } });
}

/** On the two-step page: emails a code and turns two-step sign-in on with it. */
/** Turns on two-step sign-in. This browser is not remembered unless asked, so later sign-ins still need a code. */
export async function turnOnTwoStep(page: Page, email: string, remember = false) {
  const code = await emailedCode(email, () => page.getByRole("button", { name: "Email me a code" }).click());
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("checkbox", { name: /Remember this device/ }).setChecked(remember);
  await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
}


/** A massage therapist signs up, sets up the practice and turns on two-step sign-in. */
export async function massagePractice(page: Page, name = "Casey Therapist") {
  const email = `e2e${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Massage therapy/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await turnOnTwoStep(page, email);
  await page.getByRole("link", { name: "Go to your dashboard" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  return { email, password: "a long test password" };
}

/** Books an appointment from the New appointment screen. */
export async function bookAppointment(page: Page, opts: { client: string; newClient?: boolean; date: string; time: string; weekly?: boolean; service?: string }) {
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByRole("link", { name: "New appointment" }).click();
  // Wait until the form has loaded the client list.
  await expect(page.getByLabel("Client", { exact: true }).or(page.getByLabel("New client's name"))).toBeVisible();
  if (opts.newClient) {
    const add = page.getByRole("button", { name: "Add a new client" });
    if (await add.isVisible()) await add.click();
    await page.getByLabel("New client's name").fill(opts.client);
  } else {
    await page.getByLabel("Client", { exact: true }).selectOption({ label: opts.client });
  }
  if (opts.service) await page.getByLabel("Service", { exact: true }).selectOption({ label: opts.service });
  await page.getByLabel("Date", { exact: true }).fill(opts.date);
  await page.getByLabel("Start time").fill(opts.time);
  if (opts.weekly) await page.getByLabel("Repeats").selectOption("weekly");
  await page.getByRole("button", { name: "Book appointment" }).click();
}

/** Shows the whole SOAP note on one page (a phone opens it one part at a time; the choice is remembered). */
export async function wholeNote(page: Page) {
  const toggle = page.getByRole("button", { name: "One part at a time" });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
}

/** A client's own phone, with its own address (sign-in tries are limited per address). */
export async function clientPhone(browser: Browser, info: TestInfo): Promise<Page> {
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const part = () => 1 + Math.floor(Math.random() * 250);
  const address = `10.${part()}.${part()}.${part()}`;
  await context.route("**/api/**", (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": address } }));
  const m = await context.newPage();
  m.setDefaultTimeout(15_000);
  return m;
}
