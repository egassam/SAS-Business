import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

// The birthday email uses the date of birth from the intake form (owner, 2026-12-22). Fake data only.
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

test("the birthday email: the intake form says so, and its date of birth lands on the client's page", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(60_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const api = async (method: "POST" | "PUT", url: string, data: object) => {
    const r = await page.request.fetch(`/api/businesses/${businessId}${url}`, { method, headers: { "x-sas-request": "1" }, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const casey = (await api("POST", "/clients", { name: "Casey Fox", email: `casey.${uid()}@example.com` })).id as string;
  const link = async () => `/intake#${(await api("POST", `/clients/${casey}/intake/requests`, { kinds: ["health_history"], mode: "link" })).token}`;
  const note = "We may email you on your birthday. You can unsubscribe anytime.";

  // Off: the form doesn't mention it.
  const client = await page.context().newPage();
  await client.goto(await link());
  await expect(client.getByLabel("Date of birth")).toBeVisible();
  await expect(client.getByText(note)).toHaveCount(0);
  await client.close();

  // Turned on.
  await api("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  await api("PUT", "/campaign-settings", { address: "100 Main St, Springfield, IL 62701" });
  await page.goto("/marketing/automatic");
  const birthday = page.getByRole("form", { name: /Happy birthday/ });
  await expect(birthday).toContainText("from their intake form");
  await birthday.getByRole("checkbox", { name: "Send automatically" }).check();
  await birthday.getByRole("button", { name: "Save" }).click();
  await expect(birthday.getByRole("status").or(birthday.getByRole("alert"))).toContainText("is on.");

  const form = await page.context().newPage();
  await form.goto(await link());
  await expect(form.getByLabel("Date of birth")).toHaveAccessibleDescription(note);
  await expectAccessible(form, "intake form with the birthday note");
  await noHorizontalScroll(form);
  await form.getByLabel("Date of birth").fill("1985-04-12");
  await form.getByLabel("Emergency contact's name").fill("Sam Fox");
  await form.getByLabel("Emergency contact's phone").fill("555-010-0199");
  await form.getByRole("group", { name: /massage before/ }).getByLabel("No", { exact: true }).check();
  await form.getByLabel("Your full name").fill("Casey Fox");
  await form.getByRole("button", { name: "Sign and send" }).click();
  await expect(form.getByRole("heading", { name: /Thank you/ })).toBeVisible();

  await page.goto(`/clients/${casey}`);
  await expect(page.getByRole("region", { name: "Birthday and referral" })).toContainText("April 12");
});
