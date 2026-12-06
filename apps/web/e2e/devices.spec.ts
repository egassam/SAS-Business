import { expect, test, type Page } from "@playwright/test";
import { Secret, TOTP } from "otpauth";
import { expectAccessible, massagePractice } from "./helpers";

const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("signed-in devices: see where you're signed in, sign out one other device, then all the rest", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { email, password, secret } = await massagePractice(page);
  const code = () => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();

  // Two more devices sign in to the same account.
  const others = [];
  for (const userAgent of [ANDROID, WINDOWS]) {
    const ctx = await browser.newContext({ baseURL: page.url(), userAgent });
    const res = await ctx.request.post("/api/auth/login", { headers: { "x-sas-request": "1" }, data: { email, password, code: code() } });
    expect(res.ok()).toBe(true);
    others.push(ctx);
  }
  const [phone, laptop] = others as [typeof others[0], typeof others[0]];

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Account and security/ }).click();
  const devices = page.getByRole("list", { name: "Signed-in devices" });
  await expect(devices.getByRole("listitem")).toHaveCount(3);
  await expect(devices.getByRole("listitem").first()).toContainText("This device");
  await expect(devices).toContainText("Chrome on Android phone");
  await expect(devices).toContainText("Firefox on Windows");
  await expectAccessible(page, "signed-in devices");

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  // Sign out the phone: it can no longer do anything.
  await page.getByRole("button", { name: /Sign out of Chrome on Android phone/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signed out of Chrome on Android phone." })).toBeVisible();
  await expect(devices.getByRole("listitem")).toHaveCount(2);
  expect((await phone.request.get("/api/auth/me")).status()).toBe(401);
  expect((await laptop.request.get("/api/auth/me")).status()).toBe(200);

  // Only one other is left, so "all other devices" isn't offered; sign it out too.
  await expect(page.getByRole("button", { name: "Sign out of all other devices" })).toHaveCount(0);
  await page.getByRole("button", { name: /Sign out of Firefox on Windows/ }).click();
  await expect(page.getByText("You're not signed in anywhere else.")).toBeVisible();
  expect((await laptop.request.get("/api/auth/me")).status()).toBe(401);

  // This device is still signed in.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Account and security" })).toBeVisible();
  await Promise.all(others.map((c) => c.close()));
});

test("signed-in devices: sign out of all other devices at once", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { email, password, secret } = await massagePractice(page);
  const code = () => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();
  const others = [];
  for (const userAgent of [ANDROID, WINDOWS]) {
    const ctx = await browser.newContext({ baseURL: page.url(), userAgent });
    expect((await ctx.request.post("/api/auth/login", { headers: { "x-sas-request": "1" }, data: { email, password, code: code() } })).ok()).toBe(true);
    others.push(ctx);
  }
  await page.goto("/account");
  await page.getByRole("button", { name: "Sign out of all other devices" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signed out of 2 other devices." })).toBeVisible();
  await expect(page.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem")).toHaveCount(1);
  for (const c of others) {
    expect((await c.request.get("/api/auth/me")).status()).toBe(401);
    await c.close();
  }
});
