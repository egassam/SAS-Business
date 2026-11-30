import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

test("the owner turns off two-step sign-in and then signs in with just a password", async ({ page }) => {
  test.setTimeout(90_000);
  const { email, password } = await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Account and security/ }).click();
  await expect(page.getByText(/For your account:\s*On/)).toBeVisible();
  await page.getByRole("button", { name: "Turn off two-step sign-in" }).click();
  await expect(page.getByText(/also stops requiring it for everyone/)).toBeVisible();
  await expectAccessible(page, "turn off two-step sign-in");

  await page.getByLabel("Your password").fill("not the password");
  await page.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("That password is not right.");

  await page.getByLabel("Your password").fill(password);
  await page.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Two-step sign-in is off." })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Require two-step sign-in for everyone/ })).not.toBeChecked();

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Signed straight in (back on the page they were on), with no code asked for.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByText(/For your account:\s*Off/)).toBeVisible();
  await expect(page.getByLabel("6-digit code")).toHaveCount(0);
});
