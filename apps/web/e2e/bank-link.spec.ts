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

// Plaid's sign-in window, faked: it says the person signed in to "Fake E2E Bank" and shared their accounts.
const FAKE_PLAID_JS = `window.Plaid = { create: function (o) { return { open: function () { setTimeout(function () { o.onSuccess("public-sandbox-e2e", { institution: { name: "Fake E2E Bank" } }); }, 50); }, destroy: function () {} }; } };`;

// Fake bank, fake keys, fake lines only. Plaid stays on afterwards: other tests' practices have HIPAA on, so they
// don't see it.
test("live bank connection: off for HIPAA, set up by the admin, connected, lines brought in, refreshed and removed", async ({ page }) => {
  test.setTimeout(150_000);
  await page.route("https://cdn.plaid.com/**", (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_PLAID_JS }));
  await massagePractice(page);

  // A massage practice starts with HIPAA on: statements only.
  await page.goto("/accounting/books/bank");
  const section = page.getByRole("region", { name: "Connect your bank" });
  await expect(section).toContainText("only for businesses where HIPAA doesn’t apply");
  await expect(section.getByRole("link", { name: "Connect a bank" })).toHaveCount(0);

  // The No SAS Business admin turns on Plaid (this test's business stands in for the never-billed one).
  await sql(page, "UPDATE businesses SET plan_status = 'comped', hipaa = false WHERE id = $1");
  await page.goto("/admin");
  const admin = page.getByRole("form", { name: "Live bank connection" });
  await admin.getByRole("radio", { name: "Plaid" }).check();
  await admin.getByLabel("Plaid client ID").fill("plaid_e2e_client");
  await admin.getByLabel("Plaid secret").fill("wrong secret");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("alert")).toContainText("Plaid didn't accept these keys");
  await admin.getByLabel("Plaid secret").fill("plaid_e2e_secret");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("status")).toContainText("Businesses can connect their banks.");
  await expectAccessible(page, "admin with the bank partner");

  await page.goto("/accounting/books/bank");
  await expect(section).toContainText("Included in your No SAS Business plan for up to 5 connected accounts");
  await expectAccessible(page, "bank screen, connect your bank");
  await narrowAndZoomed(page);
  await section.getByLabel("Bring in lines from").selectOption({ index: 1 });
  await section.getByRole("link", { name: "Connect a bank" }).click();

  // Back from the bank's sign-in: choose where each account's lines go.
  await expect(section.getByRole("status")).toContainText("Your bank is connected.", { timeout: 15_000 }); // the sign-in and two full page loads
  const conn = section.getByRole("group", { name: "Fake E2E Bank" });
  await expect(conn.getByLabel("Fake Checking ending 1111: lines go to")).toHaveValue(/[0-9a-f-]{36}/);
  await expect(conn.getByLabel("Fake Card ending 2222: lines go to")).toHaveValue(/[0-9a-f-]{36}/);
  await conn.getByLabel("Fake Card ending 2222: lines go to").selectOption("new");
  await expectAccessible(page, "bank connected, choosing accounts");
  await narrowAndZoomed(page);
  await conn.getByRole("button", { name: "Save and bring in lines" }).click();
  await expect(section.getByRole("status")).toContainText("Saved. 2 new lines.");
  await expect(conn).toContainText("Connected");

  // The checking line is there to sort, like a statement's.
  const picker = page.getByLabel("Account", { exact: true });
  await picker.selectOption((await picker.locator("option", { hasText: "Checking" }).first().getAttribute("value"))!);
  await expect(page.getByText("FAKE MOBILE DEPOSIT").first()).toBeVisible();

  await conn.getByRole("button", { name: "Refresh now" }).click();
  await expect(section.getByRole("status")).toContainText("Read Fake E2E Bank. 0 new lines.");

  await conn.getByRole("button", { name: "Remove" }).click();
  await expectAccessible(page, "removing a bank connection");
  await conn.getByRole("button", { name: "Yes, remove Fake E2E Bank" }).click();
  await expect(section.getByRole("status")).toContainText("Fake E2E Bank is no longer connected. The lines already brought in stay in your books.");
  await expect(page.getByText("FAKE MOBILE DEPOSIT").first()).toBeVisible();
});
