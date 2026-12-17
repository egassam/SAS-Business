import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

async function sql(page: Page, query: string) {
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(query, [me.businesses[0].id]);
  await db.end();
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  const wide = await page.evaluate(() =>
    Array.from(document.querySelectorAll("main *"))
      .filter((el) => (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1 || el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
      .slice(0, 12)
      .map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className} "${(el.textContent ?? "").trim().slice(0, 40)}" sw=${(el as HTMLElement).scrollWidth} cw=${(el as HTMLElement).clientWidth}`),
  );
  expect(overflow, wide.join("\n")).toBeLessThanOrEqual(0);
}

/** At 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

/** Meta's signed_request, signed with the test Meta app's secret (the stand-in in start-api.mjs). Fake ids only. */
function signedRequest(userId: string) {
  const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", issued_at: Math.floor(Date.now() / 1000), user_id: userId })).toString("base64url");
  return `${createHmac("sha256", "metae2esecret").update(payload).digest("base64url")}.${payload}`;
}

test("data deletion: the public page explains it, checks a code, and shows Meta's request as done", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  // The Meta app's keys (as in social.spec.ts; they stay set).
  await massagePractice(page);
  await sql(page, "UPDATE businesses SET plan_status = 'comped' WHERE id = $1");
  await page.goto("/admin");
  const admin = page.getByRole("form", { name: "Facebook and Instagram posting" });
  await admin.getByLabel("App ID").fill("1234567890");
  await admin.getByLabel("App Secret").fill("metae2esecret");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("status")).toContainText("Businesses can connect Facebook and Instagram.");

  // Meta sends a request for someone with nothing stored (a fake Facebook id).
  const res = await page.request.post("/api/webhooks/meta/data-deletion", { form: { signed_request: signedRequest(`9${Date.now()}`) } });
  expect(res.status()).toBe(200);
  const { url, confirmation_code: code } = await res.json();
  expect(url).toMatch(/\/data-deletion\?code=[0-9A-F]{20}$/);
  // A request not signed by Meta is refused.
  expect((await page.request.post("/api/webhooks/meta/data-deletion", { form: { signed_request: "abc.def" } })).status()).toBe(400);

  // Anyone (signed out) can read the page.
  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch });
  const visitor = await ctx.newPage();
  await visitor.goto("/data-deletion");
  await expect(visitor.getByRole("heading", { level: 1, name: "Deleting your Facebook and Instagram data" })).toBeVisible();
  for (const h of ["What No SAS Business keeps from Facebook", "How to delete it", "What stays", "Check a request"]) await expect(visitor.getByRole("heading", { level: 2, name: h })).toBeVisible();
  await expect(visitor.getByRole("main")).toContainText("Business integrations");
  await expect(visitor.getByRole("link", { name: "info@bcswellnessmhk.com" }).first()).toBeVisible();
  await expect(visitor.getByRole("link", { name: "privacy policy" })).toBeVisible();
  await expectAccessible(visitor, "data deletion page");
  await narrowAndZoomed(visitor);

  // Checking: empty, unknown, then the real code (as typed, lower case).
  await visitor.getByRole("button", { name: "Check" }).click();
  await expect(visitor.getByLabel("Confirmation code")).toHaveAccessibleDescription(/Enter the confirmation code/);
  await expectAccessible(visitor, "data deletion, with an error");
  await visitor.getByLabel("Confirmation code").fill("0000000000000000000A");
  await visitor.getByRole("button", { name: "Check" }).click();
  await expect(visitor.getByRole("status").filter({ hasText: "couldn't find a request with the code 0000000000000000000A" })).toBeVisible();
  await visitor.getByLabel("Confirmation code").fill(code.toLowerCase());
  await visitor.getByRole("button", { name: "Check" }).click();
  await expect(visitor.getByRole("status").filter({ hasText: `Request ${code}: done.` })).toContainText("nothing to delete");

  // The link Meta shows opens straight on the result.
  await visitor.goto(new URL(url).pathname + new URL(url).search);
  await expect(visitor.getByRole("status").filter({ hasText: `Request ${code}: done.` })).toBeVisible();
  await expect(visitor.getByLabel("Confirmation code")).toHaveValue(code);
  await expectAccessible(visitor, "data deletion, request done");
  await narrowAndZoomed(visitor);

  // The privacy policy covers Facebook and Instagram and links here.
  await visitor.goto("/privacy");
  await expect(visitor.getByRole("heading", { level: 2, name: "6. Facebook and Instagram" })).toBeVisible();
  await visitor.getByRole("link", { name: "deleting your Facebook and Instagram data" }).click();
  await expect(visitor.getByRole("heading", { level: 1, name: "Deleting your Facebook and Instagram data" })).toBeVisible();
  await ctx.close();
});
