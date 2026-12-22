import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

const H = { "x-sas-request": "1" };

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test("memberships: the owner makes a plan, signs a member up with the waiver, takes the first payment, prints the card and checks them in", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id}`;
  for (const name of ["Jamie Rivera", "Sam Rivera"]) expect((await page.request.post(`${base}/clients`, { headers: H, data: { name } })).ok()).toBe(true);

  // A massage practice starts with Memberships out of the menu; the owner turns it on in Modules.
  await page.goto("/modules");
  await page.getByRole("checkbox", { name: /^Memberships/ }).check();
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByText("Your tools were saved.")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Memberships/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Memberships" })).toBeVisible();
  await expect(page.getByText("Start by making a plan.")).toBeVisible();
  await expectAccessible(page, "memberships empty");

  // A household plan with a member discount; the sign-up fee stays off.
  await page.getByRole("link", { name: "Plans" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await page.getByLabel("Plan name").fill("Household");
  await page.getByLabel("Price a month").fill("49");
  await page.getByRole("checkbox", { name: /Member discount/ }).check();
  await page.getByLabel("Percent off", { exact: true }).fill("10");
  await page.getByRole("radio", { name: /Extra household members/ }).check();
  await page.getByLabel("Price for each extra person").fill("20");
  await page.getByLabel("Most people, the payer included").fill("3");
  await expect(page.getByText("Unlimited visits · $49.00 a month · $20.00 for each extra person, up to 3 people")).toBeVisible();
  await expectAccessible(page, "plan form");
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Household is ready" })).toBeVisible();
  await expect(page.getByText("No sign-up fee · No contract · 10% member discount")).toBeVisible();

  // The generic waiver, which the owner can change.
  await page.goto("/memberships/settings");
  await expect(page.getByLabel("Agreement", { exact: true })).toHaveValue(/RELEASE OF LIABILITY: Healing Hands Massage/);
  await expectAccessible(page, "membership settings");

  // Sign up at the desk.
  await page.goto("/memberships/new");
  await page.getByLabel("Who pays").selectOption({ label: "Jamie Rivera" });
  await page.getByLabel("Plan", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("Add a person").selectOption({ label: "Sam Rivera" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Household for 2 people: $69.00 a month.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Membership agreement and waiver" })).toContainText("By typing my name below");
  await expectAccessible(page, "sign up");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("alert")).toContainText("needs to agree");
  await page.getByRole("checkbox", { name: /agrees to the terms/ }).check();
  await page.getByLabel("Member's full name, to sign").fill("Jamie Rivera");
  await page.getByRole("button", { name: "Sign up" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Jamie Rivera" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Signed up" })).toBeVisible();
  await expect(page.getByText("$69.00 a month")).toBeVisible();
  await expectAccessible(page, "membership");

  // The first month, paid at checkout; the member discount comes off a service automatically.
  await page.getByRole("link", { name: /Take payment/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  const items = page.getByRole("list", { name: "Items in this sale" });
  await expect(items).toContainText("Membership dues: Household");
  await expect(page.getByRole("checkbox", { name: /Member discount: 10%/ })).toBeChecked();
  await expectAccessible(page, "checkout with dues");
  await page.getByRole("button", { name: "Complete sale" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt/ })).toBeVisible();

  await page.goto("/memberships");
  await page.getByRole("link", { name: /Jamie Rivera/ }).click();
  await expect(page.getByText(/Paid \(receipt #/)).toBeVisible();
  await page.getByRole("link", { name: "Member cards" }).click();
  await expect(page.getByRole("list", { name: "Member cards" }).getByRole("listitem")).toHaveCount(2);
  await expectAccessible(page, "member cards");
  // The two cards can come in either order: take Jamie's.
  const code = (await page.getByRole("list", { name: "Member cards" }).getByRole("listitem").filter({ hasText: "Jamie Rivera" }).locator("code").first().textContent())!;

  // Check-in by code, then by name.
  await page.goto("/check-in");
  await page.getByLabel("Member code").fill(code);
  await page.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Jamie Rivera is checked in" })).toBeVisible();
  await expect(page.getByText("1 visit this month")).toBeVisible();
  await expectAccessible(page, "checked in");
  await page.getByLabel("Member's name").fill("sam");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("button", { name: "Check in Sam Rivera" }).click();
  await expect(page.getByRole("heading", { name: "Sam Rivera is checked in" })).toBeVisible();

  // Freeze: check-in says no, and staff can let them in anyway.
  await page.getByRole("link", { name: "Open membership" }).click();
  await page.getByRole("button", { name: "Freeze", exact: true }).click();
  await expectAccessible(page, "freeze");
  await page.getByRole("button", { name: "Freeze membership" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Frozen" })).toBeVisible();
  await page.goto("/check-in");
  await page.getByLabel("Member code").fill(code);
  await page.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(page.getByText("This membership is frozen.")).toBeVisible();
  await expectAccessible(page, "refused");
  await page.getByRole("button", { name: "Let Jamie Rivera in anyway" }).click();
  await expect(page.getByText("Let in anyway (recorded).")).toBeVisible();

  // Cancel at the end of the time paid for.
  await page.getByRole("link", { name: "Open membership" }).click();
  await page.getByRole("button", { name: "Unfreeze" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Unfrozen" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel membership" }).click();
  await expectAccessible(page, "cancel");
  await page.getByRole("group", { name: "Cancel membership" }).getByRole("button", { name: "Cancel membership" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Cancelled." })).toBeVisible();
  await expect(page.getByText(/Cancelled: ends/)).toBeVisible();

  await noSideScroll(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noSideScroll(page);
  for (const path of ["/memberships", "/memberships/plans", "/memberships/new", "/check-in"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await noSideScroll(page);
  }
});
