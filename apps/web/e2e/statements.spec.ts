import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

// Statements for insurance in the client portal (owner, 2026-12-14). Fake data only.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const codes = (to: string) =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => /^Subject: (\d{6}) is your sign-in code/m.exec(m)?.[1])
    .filter((c): c is string => !!c);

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

test("statements for insurance: the owner adds a tax ID and license, the client makes, prints and saves a statement", async ({ page, browser }, info) => {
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
  const slug = `stmt-${info.project.name}-${uid()}`;
  const clientEmail = `jamie.${uid()}@example.com`;
  await api("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  await api("PUT", "/booking/settings", { enabled: false, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
  const jamie = (await api("POST", "/clients", { name: "Jamie Rivera", email: clientEmail })).id as string;
  await api("POST", "/sales", { clientId: jamie, lines: [{ kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false }, { kind: "product", name: "Arnica gel", unitCents: 1500, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 10500 }] });

  // The owner sets the details once.
  await page.goto("/more");
  await page.getByRole("link", { name: /Statements for insurance/ }).click();
  await expect(page.getByRole("heading", { name: "Statements for insurance", level: 1 })).toBeVisible();
  await page.getByLabel("Tax ID (EIN)").fill("12-3456789");
  await page.getByLabel("Business NPI (optional)").fill("123");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("An NPI is 10 digits.");
  await page.getByLabel("Business NPI (optional)").fill("1234567893");
  await page.getByLabel(/^License number for/).first().fill("LMT 12345 (Kansas)");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").or(page.getByRole("alert"))).toContainText("Saved.");
  await expectAccessible(page, "statement settings");
  await noHorizontalScroll(page);

  // The client signs in and makes a statement.
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.goto(`/portal/${slug}`);
  await client.getByLabel("Email").fill(clientEmail);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect.poll(() => codes(clientEmail).length, { timeout: 10_000 }).toBe(1);
  await client.getByLabel("6-digit code").fill(codes(clientEmail)[0]!);
  await client.getByRole("button", { name: "Sign in" }).click();
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();

  const form = client.getByRole("region", { name: "Statements for insurance" });
  await expect(form.getByLabel("From")).toHaveValue(/^\d{4}-01-01$/);
  await expectAccessible(client, "portal: statement form");
  await form.getByRole("button", { name: "Show statement" }).click();

  const doc = client.getByRole("article", { name: "Statement for insurance" });
  await expect(client.getByRole("heading", { name: "Statement for insurance" })).toBeFocused();
  await expect(doc).toContainText("Jamie Rivera");
  await expect(doc).toContainText("Tax ID: 12-3456789");
  await expect(doc).toContainText("NPI: 1234567893");
  await expect(doc).toContainText("60-minute massage");
  await expect(doc).toContainText("License LMT 12345 (Kansas)");
  await expect(doc).not.toContainText("Arnica gel");
  await expect(doc.getByRole("row", { name: /Total paid/ })).toContainText("$90.00");
  await expectAccessible(client, "portal: statement");
  await noHorizontalScroll(client);

  const [download] = await Promise.all([client.waitForEvent("download"), client.getByRole("link", { name: "Save as PDF" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^statement-\d{4}-01-01-to-\d{4}-\d{2}-\d{2}\.pdf$/);
  await expect(client.getByRole("button", { name: "Print" })).toBeVisible();

  // Signed out (the session ended) and then Save as PDF: back to sign in with a plain message, never raw error text.
  await context.clearCookies();
  await client.getByRole("link", { name: "Save as PDF" }).click();
  await expect(client.getByText(/You were signed out/)).toBeVisible();
  await expect(client.getByText("portal_signed_out")).toHaveCount(0);
  await expect(client.getByRole("button", { name: "Email me a code" })).toBeVisible();

  await context.close();
});
