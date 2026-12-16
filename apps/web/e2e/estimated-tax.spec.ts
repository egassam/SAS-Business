import { expect, test, type Page } from "@playwright/test";
import { emailedCode, expectAccessible, massagePractice, uid } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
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

function call(page: Page, method: string, url: string, body?: object) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    },
    { method, url, body },
  );
}

// Fake owner, fake tax figures, fake accountant only.
test("quarterly estimated taxes: both ways, a payment recorded and removed; the accountant only looks", async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  await massagePractice(page);

  await page.goto("/accounting/books");
  await page.getByRole("link", { name: /^Quarterly estimated taxes/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Quarterly estimated taxes" })).toBeVisible();
  await expect(page.getByText(/An estimate, not tax advice\./).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your tax" })).toBeVisible();
  await expectAccessible(page, "estimated taxes");
  await narrowAndZoomed(page);

  // Safe harbor: 110% of last year's $20,000 (income over $150,000) = $22,000, $5,500 a quarter; 5% state.
  await page.getByLabel("Safe harbor: last year's total tax").check();
  await page.getByLabel("State income tax rate (%), optional").fill("5");
  await page.getByLabel("Filing status").selectOption({ label: "Married filing jointly" });
  await page.getByLabel("Last year's total federal tax").fill("20000");
  await page.getByLabel("Last year's adjusted gross income").fill("160000");
  await page.getByRole("button", { name: "Save choices" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Saved your \d{4} estimated tax choices\./ })).toBeVisible();
  await expect(page.getByText("Using the safe harbor", { exact: false })).toBeVisible();
  await expect(page.getByText("Federal: $5,500.00 suggested").first()).toBeVisible();

  await page.getByLabel("Quarter", { exact: true }).selectOption({ index: 0 });
  await page.getByLabel("Amount paid").fill("5500");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Recorded \$5,500\.00 federal for quarter 1 of \d{4}\./ })).toBeVisible();
  await expect(page.getByText("Federal: $5,500.00 suggested, $5,500.00 paid")).toBeVisible();
  await expectAccessible(page, "estimated taxes with a payment");
  await narrowAndZoomed(page);

  // The owner invites a look-only accountant.
  await page.goto("/team");
  await page.getByRole("button", { name: "Bookkeeper or accountant" }).click();
  await page.getByLabel("What they can do in No SAS Business").selectOption("accountant");
  const email = `acct${uid()}@example.com`;
  await page.getByLabel("Their name (optional)").fill("Fake Accountant");
  await page.getByLabel("Their email").fill(email);
  await page.getByRole("button", { name: "Get an invitation link" }).click();
  const token = (await page.getByLabel(/Link for Fake Accountant/).inputValue()).split("#")[1];
  await expectAccessible(page, "team page inviting an accountant");

  const use = test.info().project.use;
  const ctx = await browser.newContext({ baseURL, viewport: use.viewport, userAgent: use.userAgent, isMobile: use.isMobile, hasTouch: use.hasTouch, timezoneId: use.timezoneId });
  const acct = await ctx.newPage();
  await acct.goto("/");
  await call(acct, "POST", "/api/auth/register", { name: "Fake Accountant", email, password: "a long test password" });
  expect((await call(acct, "POST", "/api/team/invite/accept", { token })).status).toBe(200);
  await call(acct, "POST", "/api/auth/mfa/enable", { code: await emailedCode(email, () => call(acct, "POST", "/api/auth/mfa/setup", {})) });

  await acct.goto("/accounting/books/estimated-tax");
  await expect(acct.getByRole("heading", { level: 1, name: "Quarterly estimated taxes" })).toBeVisible();
  await expect(acct.getByText("Federal: $5,500.00 suggested, $5,500.00 paid")).toBeVisible();
  await expect(acct.getByRole("button", { name: "Save choices" })).toHaveCount(0);
  await expect(acct.getByRole("button", { name: "Record payment" })).toHaveCount(0);
  await expect(acct.getByRole("button", { name: /^Remove the/ })).toHaveCount(0);
  await expectAccessible(acct, "estimated taxes, accountant");
  await narrowAndZoomed(acct);
  await acct.goto("/accounting/books");
  await expect(acct.getByRole("link", { name: /^Trial balance/ })).toBeVisible();
  await expect(acct.getByRole("link", { name: /^New journal entry/ })).toHaveCount(0);
  const me = (await call(acct, "GET", "/api/auth/me")).json;
  expect((await call(acct, "GET", `/api/businesses/${me.businesses[0].id}/clients`)).status).toBe(403);
  await ctx.close();

  // The owner removes the payment.
  await page.goto("/accounting/books/estimated-tax");
  await page.getByRole("button", { name: /^Remove the \$5,500\.00 payment/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Removed the payment." })).toBeVisible();
  await expect(page.getByText("None recorded yet.")).toBeVisible();
});
