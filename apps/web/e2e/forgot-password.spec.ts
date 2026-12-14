import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { emailedCode, expectAccessible, massagePractice } from "./helpers";

// Forgot password (owner, 2026-12-14). Fake data only.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mails = (to: string) =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => m.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
const resetTokens = (to: string) => mails(to).map((m) => /\/reset-password#([A-Za-z0-9_-]{20,})/.exec(m)?.[1]).filter((t): t is string => !!t);

test("forgot password: a link is emailed, a new password is chosen, and signing in asks for the two-step code", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(120_000);
  const { email, password } = await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Forgot password" })).toBeVisible();
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByLabel("Email")).toHaveAccessibleDescription(/Enter your email address/);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "we've sent a link" })).toBeVisible();
  await expectAccessible(page, "forgot password, sent");
  await expect.poll(() => resetTokens(email).length, { timeout: 10_000 }).toBe(1);

  await page.goto(`/reset-password#${resetTokens(email)[0]}`);
  await expect(page.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeVisible();
  // The code is taken out of the address bar.
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByLabel("New password again").fill("different");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByLabel("New password", { exact: true })).toHaveAccessibleDescription(/Use at least 12 characters/);
  await expect(page.getByLabel("New password again")).toHaveAccessibleDescription(/don't match/);
  await expectAccessible(page, "choose a new password, errors");
  await page.getByLabel("New password", { exact: true }).fill("my brand new password");
  await page.getByLabel("New password again").fill("my brand new password");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your password was changed." })).toBeVisible();
  await expect.poll(() => mails(email).filter((m) => /^Subject: Your No SAS Business password was changed/m.test(m)).length, { timeout: 10_000 }).toBe(1);

  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("do not match");
  await page.getByLabel("Password").fill("my brand new password");
  const code = await emailedCode(email, () => page.getByRole("button", { name: "Sign in" }).click());
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" }).or(page.getByRole("heading", { level: 1, name: /Welcome/ })).first()).toBeVisible();

  // The link worked once.
  await page.goto(`/reset-password#${resetTokens(email)[0]}`);
  await page.getByLabel("New password", { exact: true }).fill("yet another password");
  await page.getByLabel("New password again").fill("yet another password");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("alert")).toContainText("expired or was already used");
});
