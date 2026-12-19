import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, fillEmailedCode, massagePractice } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fits(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("closing: the owner closes the business, reopens it, closes it again, then closes their account", async ({ page }) => {
  test.setTimeout(150_000);
  const { email } = await massagePractice(page);

  // Closing your account is refused while you own the business, and says what to do.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Account and security/ }).click();
  const account = page.getByRole("region", { name: "Close your account" });
  await account.getByRole("button", { name: "Close your account…" }).click();
  await account.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(account, email);
  await account.getByLabel(/I understand my account is closed for good/).check();
  await account.getByRole("button", { name: "Close my account" }).click();
  await expect(account.getByRole("alert")).toContainText("You still own Healing Hands Massage. Close it first");
  await expectAccessible(page, "account with close account open");

  // Close the business from Your data.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Your data/ }).click();
  const closing = page.getByRole("region", { name: "Close this business" });
  await closing.getByRole("button", { name: "Close this business…" }).click();
  const closeButton = closing.getByRole("button", { name: "Close business" });
  await closing.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(closing, email);
  await expect(closeButton).toBeDisabled();
  await closing.getByLabel(/will be deleted on/).check();
  await expectAccessible(page, "close this business");
  await fits(page);
  await closeButton.click();

  // The closed screen: reopen, download, or close your account; nothing else.
  await expect(page.getByRole("heading", { level: 1, name: "Healing Hands Massage is closed" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Deleted on / })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Download all your data" })).toBeVisible();
  await expectAccessible(page, "closed business");
  await fits(page);
  await page.getByRole("button", { name: "Reopen business" }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

  // Close it again, then close the account.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Your data/ }).click();
  await closing.getByRole("button", { name: "Close this business…" }).click();
  await closing.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(closing, email);
  await closing.getByLabel(/will be deleted on/).check();
  await closeButton.click();
  await expect(page.getByRole("heading", { level: 1, name: "Healing Hands Massage is closed" })).toBeVisible();
  await account.getByRole("button", { name: "Close your account…" }).click();
  await account.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(account, email);
  await account.getByLabel(/I understand my account is closed for good/).check();
  await account.getByRole("button", { name: "Close my account" }).click();
  await expect(page.getByText("Your account is closed. Your name and email were removed.")).toBeVisible();

  // Signing in again doesn't work.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: /Sign in/ }).click();
  await expect(page.getByRole("alert")).toContainText("That email and password do not match.");
});

test("closing: a closed business can be deleted now, after the password, and leaves the business list", async ({ page }) => {
  test.setTimeout(150_000);
  const { email } = await massagePractice(page);
  // A second business, closed, like the owner's old Test Studio.
  const made = await page.request.post("/api/businesses", { headers: { "x-sas-request": "1" }, data: { name: "Test Studio", templateId: "massage", timezone: "America/Chicago" } });
  expect(made.status()).toBe(201);
  await page.goto("/more");
  await page.getByRole("button", { name: /switch business/ }).click();
  await page.getByRole("button", { name: /^Test Studio/ }).click();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Your data/ }).click();
  const closing = page.getByRole("region", { name: "Close this business" });
  await closing.getByRole("button", { name: "Close this business…" }).click();
  await closing.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(closing, email);
  await closing.getByLabel(/will be deleted on/).check();
  await closing.getByRole("button", { name: "Close business" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Test Studio is closed" })).toBeVisible();

  const del = page.getByRole("region", { name: "Delete it now" });
  await del.getByRole("button", { name: "Delete Test Studio now" }).click();
  await expect(del.getByText(/This can’t be undone/)).toBeVisible();
  const go = del.getByRole("button", { name: "Delete for good" });
  await expect(go).toBeDisabled();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectAccessible(page, `delete now ${scheme}`);
  }
  await fits(page);
  // Keep it closes the step; a wrong password is said plainly.
  await del.getByRole("button", { name: "Keep it" }).click();
  await del.getByRole("button", { name: "Delete Test Studio now" }).click();
  await del.getByLabel("Your password").fill("not my password");
  await fillEmailedCode(del, email);
  await go.click();
  await expect(del.getByRole("alert")).toBeVisible();
  await del.getByLabel("Your password").fill("a long test password");
  await fillEmailedCode(del, email);
  await go.click();

  // Back in the open business, and Test Studio is gone: with one business left, there's no list to switch.
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(page.getByRole("button", { name: /switch business/ })).toHaveCount(0);
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.businesses.map((b: { name: string }) => b.name)).toEqual(["Healing Hands Massage"]);
});
