import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";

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

export const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

let n = 0;

/** A massage therapist signs up, sets up the practice and turns on two-step sign-in. */
export async function massagePractice(page: Page, name = "Casey Therapist") {
  const email = `e2e${Date.now()}${++n}@example.com`;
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
  const secret = (await page.locator("code.secret").innerText()).replace(/\s/g, "");
  await page.getByLabel("6-digit code").fill(new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate());
  await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await page.getByRole("link", { name: "Go to your dashboard" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  return { email, password: "a long test password", secret };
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
