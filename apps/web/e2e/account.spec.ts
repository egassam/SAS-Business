import { expect, test } from "@playwright/test";
import { emailedCode, expectAccessible, massagePractice } from "./helpers";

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

test("signing in with two-step on: a code is emailed, a used code is refused, a new one can be sent", async ({ page }) => {
  test.setTimeout(90_000);
  const { email, password } = await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  const first = await emailedCode(email, () => page.getByRole("button", { name: "Sign in" }).click());
  await expect(page.getByRole("status").filter({ hasText: "We emailed a 6-digit code" })).toBeVisible();
  await expectAccessible(page, "sign in, code emailed");
  await page.getByLabel("6-digit code").fill(first === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("That code did not work");
  const second = await emailedCode(email, () => page.getByRole("button", { name: "Send a new code" }).click());
  await page.getByLabel("6-digit code").fill(second);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Signed in, back on the page they were on.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByLabel("6-digit code")).toHaveCount(0);
});

test("a remembered device signs in with just the password; forgetting it brings the code back", async ({ page }) => {
  test.setTimeout(90_000);
  const { email, password } = await massagePractice(page);
  const signOut = async () => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
  };
  await signOut();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  const code = await emailedCode(email, () => page.getByRole("button", { name: "Sign in" }).click());
  const remember = page.getByRole("checkbox", { name: /Remember this device for 30 days/ });
  await expect(remember).toBeChecked(); // on by default
  await expectAccessible(page, "sign in, remember this device");
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  // Next time on this browser: the password alone.
  await signOut();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByLabel("6-digit code")).toHaveCount(0);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Account and security/ }).click();
  await expect(page.getByText(/Remembered devices \(no code needed for 30 days\):\s*1/)).toBeVisible();
  await expectAccessible(page, "account, remembered devices");
  await page.getByRole("button", { name: "Forget remembered devices" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Remembered devices forgotten" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Forget remembered devices" })).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("6-digit code")).toBeVisible();
});
