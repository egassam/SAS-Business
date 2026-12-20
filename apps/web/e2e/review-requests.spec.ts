import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

// Automatic review requests (owner, 2026-12-20): the setting, and Reviews on the client's page. Fake data only.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mails = (to: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => m.replace(/=\r?\n/g, "").replace(/=3D/g, "="));

/** No sideways scrolling at 320px wide, or with 200% text. */
async function noHorizontalScroll(page: Page) {
  const size = page.viewportSize()!;
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("review requests: turned on with the review link, then asked by hand and Don't ask on the client's page", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(120_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const api = async (method: "POST" | "PUT", url: string, data: object) => {
    const r = await page.request.fetch(`/api/businesses/${businessId}${url}`, { method, headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  await api("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  await api("PUT", "/campaign-settings", { address: "100 Main St, Springfield, IL 62701" });
  const email = `casey.${uid()}@example.com`;
  const casey = (await api("POST", "/clients", { name: "Casey Fox", email })).id as string;
  // 5 days ago: past the automatic request's window (1 to 3 days), so the background sender leaves Casey alone.
  const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
  await api("POST", "/appointments", { staffUserId: me.user.id, clientId: casey, date: fiveDaysAgo, startMinute: 600, durationMinutes: 60, allowOutsideHours: true });

  // Automatic emails: Ask for a review needs the review link.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Automatic emails/ }).click();
  const review = page.getByRole("form", { name: /Ask for a review/ });
  await expect(review).toContainText("at most once every 6 months");
  await review.getByRole("checkbox", { name: "Send automatically" }).check();
  await review.getByRole("button", { name: "Save" }).click();
  await expect(review.getByRole("alert")).toContainText("Add your review link");
  await review.getByLabel("Your review link").fill("https://example.com/review-us");
  await expectAccessible(page, "automatic emails with review request");
  await noHorizontalScroll(page);
  await review.getByRole("button", { name: "Save" }).click();
  await expect(review.getByRole("status").or(review.getByRole("alert"))).toContainText("Ask for a review is on.");

  // The client's page: ask now, then Don't ask.
  await page.goto(`/clients/${casey}`);
  const card = page.getByRole("region", { name: "Reviews" });
  await expect(card).toContainText("Not asked for a review yet.");
  await expect(card).toContainText("Automatic review requests are on");
  await expectAccessible(page, "client page, reviews");
  await noHorizontalScroll(page);
  await card.getByRole("button", { name: "Ask for a review" }).click();
  await expect(card.getByRole("status")).toContainText("Review request sent to Casey.");
  await expect(card).toContainText("Last asked for a review on");
  await expect.poll(() => mails(email).length, { timeout: 10_000 }).toBe(1);
  const mail = mails(email)[0]!;
  expect(mail).toContain("https://example.com/review-us");
  expect(mail).toContain("Something not right? Just reply to this email");
  await card.getByRole("checkbox", { name: "Don't ask this client for reviews" }).check();
  await expect(card).toContainText("Can't ask right now: This client is marked Don't ask for reviews.");
  await expect(card.getByRole("button", { name: "Ask for a review" })).toHaveCount(0);
  await expectAccessible(page, "client page, reviews, Don't ask");
});
