import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

/** Sets this test's business's plan directly in the throwaway test database. */
async function setPlan(page: Page, sql: string) {
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(`UPDATE businesses SET ${sql} WHERE id = $1`, [me.businesses[0].id]);
  await db.end();
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("plan: free trial and price, the trial's last days, read-only after it, and the admin page", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "changes the test database");
  test.setTimeout(120_000);
  await massagePractice(page);
  await setPlan(page, "plan_status = 'none', trial_ends_at = now() + interval '20 days'");
  await page.goto("/more");

  // More → Your plan: the trial, and the price for one person.
  await page.getByRole("link", { name: /^Your plan/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your plan" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Where it stands" })).toContainText(/Free trial: (19|20) days left/);
  const price = page.getByRole("region", { name: "Your price" });
  await expect(price).toContainText("Solo: 1 person and 1 location.");
  await expect(price).toContainText("Texting is the one add-on");
  // Two ways to pay: month to month (chosen first) or the year up front.
  const ways = price.getByRole("group", { name: "How to pay" });
  await expect(ways.getByRole("radio", { name: /^\$49\.00 a month/ })).toBeChecked();
  await expect(price.locator("dd.total")).toHaveText("$49.00");
  await expect(price.locator("dt.total")).toHaveText("Each month");
  await expect(price.getByRole("link", { name: "subscription terms" })).toHaveAttribute("href", "/terms");
  await expect(price).not.toContainText("commitment");
  await ways.getByRole("radio", { name: /\$490\.00 for the year, paid up front: 2 months free/ }).check();
  await expect(price.locator("dd.total")).toHaveText("$490.00");
  await expect(price.locator("dt.total")).toHaveText("Each year");
  // No SAS Business's own Stripe account isn't connected in tests.
  await expect(price).toContainText("Subscribing opens soon.");
  await expectAccessible(page, "your plan");
  await noHorizontalScroll(page);

  // Inviting someone shows what the plan will cost.
  await page.goto("/team");
  await page.getByRole("button", { name: "Chiropractor" }).click();
  await expect(page.getByText("When they join, your No SAS Business plan goes up $50.00 a month (from Solo to Team) (you have 1 person).")).toBeVisible();
  // Accountants join free.
  await page.getByRole("button", { name: "Bookkeeper or accountant" }).click();
  await page.getByLabel("What they can do in No SAS Business").selectOption("accountant");
  await expect(page.getByText("Accountants join free: your No SAS Business plan price stays the same.")).toBeVisible();

  // The trial's last week: a banner on every screen.
  await setPlan(page, "trial_ends_at = now() + interval '3 days'");
  await page.goto("/");
  const banner = page.getByRole("region", { name: "Your plan" });
  await expect(banner).toContainText(/Your free trial ends in [23] days/);
  await expectAccessible(page, "trial ending banner");

  // The trial is over: read-only, with everything still visible.
  await setPlan(page, "trial_ends_at = now() - interval '1 day'");
  await page.goto("/clients");
  await expect(banner).toContainText("Read-only");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("alert")).toContainText("This business is read-only");
  await expectAccessible(page, "read-only business");
  await banner.getByRole("link", { name: "Subscribe" }).click();
  await expect(page.getByRole("region", { name: "Where it stands" })).toContainText("Your free trial has ended");

  // The No SAS Business admin (a never-billed business's owner) sees every business, and no plan to pay.
  await setPlan(page, "plan_status = 'comped'");
  await page.goto("/more");
  await expect(page.getByRole("link", { name: /^Your plan/ })).toHaveCount(0);
  await page.getByRole("link", { name: /^No SAS Business admin/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "No SAS Business admin" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Prices" })).toContainText("Solo (1 person)$49.00");
  await expect(page.getByRole("region", { name: "Prices" })).toContainText("Team (up to 5 people)$99.00");
  await expect(page.getByRole("region", { name: "Prices" })).toContainText("AccountantsFree");
  await expect(page.getByRole("region", { name: "Sales tax on subscriptions" })).toContainText("Off. Subscriptions are charged with no sales tax.");
  await expect(page.getByRole("region", { name: /Businesses \(\d+\)/ })).toContainText("Never billed");
  await page.getByLabel("Publishable key").fill("pk_test_abc");
  await page.getByLabel("Secret key").fill("sk_live_abc");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("alert")).toContainText("Use two test keys or two live keys");
  await expectAccessible(page, "No SAS Business admin");
  // No sideways scroll on a 320px phone or with text at 200% (fixed 2026-12-20).
  for (const [width, font] of [[320, ""], [page.viewportSize()!.width, "200%"]] as const) {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width, height: size.height });
    await page.evaluate((f) => (document.documentElement.style.fontSize = f), font);
    const wide = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      const over = Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
      const vw = document.documentElement.clientWidth;
      const culprits = over > 0 ? [...document.body.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > vw + 1 && e.children.length < 3).slice(0, 8).map((e) => `${e.tagName}.${e.className} r=${Math.round(e.getBoundingClientRect().right)}: ${(e.textContent ?? "").slice(0, 30)}`) : [];
      const mainOver = main.scrollWidth - main.clientWidth;
      return { over, culprits: mainOver > 0 && !culprits.length ? [...main.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).slice(0, 8).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}/${e.clientWidth}: ${(e.textContent ?? "").slice(0, 40)}`) : culprits };
    });
    expect(wide, `${width}px ${font}`).toEqual({ over: 0, culprits: [] });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize(size);
  }
  await noHorizontalScroll(page);
});

test("plan: switch between month to month and the year up front (loose end (p))", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "changes the test database");
  await massagePractice(page);
  await setPlan(page, "plan_status = 'active', plan_subscription_id = 'sub_e2e_' || id, plan_term = 'monthly', plan_period_end = now() + interval '20 days', trial_ends_at = now() - interval '9 days'");
  await page.goto("/plan");
  const price = page.getByRole("region", { name: "Your price" });
  await price.getByRole("button", { name: "Switch to paying for the year: 2 months free" }).click();
  const ask = price.getByRole("group", { name: "Pay for the year?" });
  await expect(ask).toContainText("Your card is charged $490.00 today, less what's left of the month you've already paid.");
  await expectAccessible(page, "plan, switch to yearly");
  await noHorizontalScroll(page);
  // Stripe isn't connected in tests: it says so and nothing changes.
  await ask.getByRole("button", { name: "Yes, pay for the year" }).click();
  await expect(page.getByRole("alert")).toContainText("There's no running plan to change.");
  await ask.getByRole("button", { name: "Keep it as it is" }).click();
  await expect(ask).toHaveCount(0);

  // A yearly plan that's changing when its year ends.
  await setPlan(page, "plan_term = 'yearly', plan_period_end = now() + interval '200 days'");
  await page.reload();
  await price.getByRole("button", { name: "Switch to month to month" }).click();
  await expect(price.getByRole("group", { name: "Switch to month to month?" })).toContainText("then it's $49.00 a month");
  await setPlan(page, "plan_next_term = 'monthly'");
  await page.reload();
  await expect(page.getByRole("region", { name: "Where it stands" })).toContainText("It changes to month to month on");
  await expect(price.getByRole("button", { name: "Stay on the yearly plan" })).toBeVisible();
  await expectAccessible(page, "plan, changing to monthly");
});

test("plan: someone who isn't the No SAS Business admin can't open the admin page", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "changes the test database");
  await massagePractice(page);
  await setPlan(page, "plan_status = 'none'");
  await page.goto("/more");
  await expect(page.getByRole("link", { name: /^No SAS Business admin/ })).toHaveCount(0);
  await page.goto("/admin");
  await expect(page.getByRole("alert")).toContainText("Only the No SAS Business admin can open this page.");
});

test("plan: the subscription terms page is public and readable", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1, name: "No SAS Business subscription terms" })).toBeVisible();
  await expect(page.getByRole("region", { name: "7. Kansas law and limits" })).toContainText("limited to the total amount you have paid");
  await expect(page.getByRole("heading", { level: 2, name: "3. Two ways to pay" })).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Solo: $49.00 a month for 1 person.");
  await expect(page.getByRole("main")).toContainText("Team: $99.00 a month for up to 5 people");
  await expect(page.getByRole("main")).toContainText("except accountants, who join free");
  await expect(page.getByRole("main")).toContainText("There is no commitment either way.");
  await expect(page.getByRole("main")).not.toContainText("1-year commitment");
  await expectAccessible(page, "subscription terms");
  await noHorizontalScroll(page);
});

test("plan: the fees page is public and works out what a business would pay, matching the bill (review idea 7)", async ({ page }) => {
  await page.goto("/fees");
  await expect(page.getByRole("heading", { level: 1, name: "Prices and fees" })).toBeVisible();
  const total = page.getByRole("region", { name: "What your business would pay" }).getByRole("status");
  await expect(total).toContainText("$49.00 a month, or $490.00 for a year paid up front");
  await page.getByRole("checkbox", { name: "Texting (add-on)" }).check();
  await expect(total).toContainText("$64.00 a month, or $640.00 for a year paid up front");
  await expect(total).toContainText("$25.00 setup charge, once");
  await page.getByRole("checkbox", { name: "Texting (add-on)" }).uncheck();
  // 7 people, 2 locations, 6 bank accounts: 99 + 20 + 20 + 2.
  await page.getByLabel("People on your team").fill("7");
  await page.getByLabel("Locations").fill("2");
  await page.getByLabel("Connected bank accounts").fill("6");
  await expect(total).toContainText("$141.00 a month, or $1,410.00 for a year paid up front");
  await expectAccessible(page, "prices and fees");
  await noHorizontalScroll(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.getByRole("link", { name: "subscription terms" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "No SAS Business subscription terms" })).toBeVisible();
});
