import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

// Fake data only. The gym (a made-up spot) and a phone at its door, then across town.
const GYM = { latitude: 39.1836, longitude: -96.5717 };
const ACROSS_TOWN = { latitude: 39.2036, longitude: -96.5717 };

/** A plan and a member, through the API; returns the member page's token. */
async function seed(page: Page): Promise<string> {
  const url = await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    const b = me.businesses[0].id;
    const call = (method: string, url: string, body?: object) =>
      fetch(`/api/businesses/${b}${url}`, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) => r.json());
    const plan = await call("POST", "/membership-plans", {
      name: "Unlimited", access: "unlimited", period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
      discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, online: false,
    });
    const client = await call("POST", "/clients", { name: "Jamie Rivera" });
    const account = await call("POST", "/memberships", { planId: plan.id, clientId: client.id, agreed: true, signedName: "Jamie Rivera" });
    return (await call("GET", `/memberships/${account.id}/link`)).url as string;
  });
  return /#([A-Za-z0-9_-]+)$/.exec(url)![1]!;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("door: the owner connects Kisi and sets the door; a member opens it at the door; staff open it at check-in", async ({ page, browser, context }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Kisi");
  test.setTimeout(150_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1", [me.businesses[0].id, new URL(page.url()).origin]);
  await db.end();
  const token = await seed(page);

  // The owner sets up the door, standing at it.
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(GYM);
  await page.goto("/memberships/settings");
  const door = page.getByRole("region", { name: "Door" });
  await door.getByLabel("Kisi API key").fill("kisi_e2e_key_123");
  await door.getByRole("button", { name: "Connect Kisi" }).click();
  await expect(door.getByRole("status")).toContainText("Kisi is connected. Your door: Front door.");
  await expect(door.getByLabel("Door to open")).toHaveValue("501");
  await door.getByRole("button", { name: "I'm at the door: use my location" }).click();
  await expect(door.getByRole("status")).toContainText("Got the door's place.");
  // Door hours: each day can be set (the test keeps 24/7 so it passes at any hour).
  await door.getByRole("checkbox", { name: "Any time (24/7)" }).uncheck();
  await expect(door.getByLabel("Monday opens")).toHaveValue("05:00");
  await expectAccessible(page, "door settings with hours");
  await door.getByRole("checkbox", { name: "Any time (24/7)" }).check();
  await door.getByRole("checkbox", { name: /Members can open the door from their page/ }).check();
  await door.getByRole("button", { name: "Save door settings" }).click();
  await expect(door.getByRole("status")).toContainText("Members can open the door from their page.");
  await door.getByRole("button", { name: "Try the door" }).click();
  await expect(door.getByRole("status")).toContainText("The door opened.");
  await expectAccessible(page, "door settings");

  // The member, on their own phone at the door.
  const phone = await browser.newContext({ ...info.project.use, permissions: ["geolocation"], geolocation: GYM });
  const member = await phone.newPage();
  await member.goto(`/member#${token}`);
  const open = member.getByRole("region", { name: "Open the door" });
  await expect(open).toContainText("The door can be opened any time.");
  await open.getByRole("button", { name: "Open the door" }).click();
  await expect(open.getByRole("status")).toContainText("The door is open. Welcome in, Jamie Rivera! You're checked in for today.");
  await expectAccessible(member, "member opened the door");
  // From across town: refused, and said why.
  await phone.setGeolocation(ACROSS_TOWN);
  await open.getByRole("button", { name: "Open the door" }).click();
  await expect(open.getByRole("alert")).toContainText("You need to be at the door to open it.");
  await expectAccessible(member, "member too far from the door");
  await member.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(member)).toBeLessThanOrEqual(0);
  await member.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(member)).toBeLessThanOrEqual(0);
  await phone.close();

  // Staff at the check-in screen.
  await page.goto("/check-in");
  await page.getByLabel("Member's name").fill("Jamie");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("button", { name: "Check in Jamie Rivera" }).click();
  await expect(page.getByRole("heading", { name: "Jamie Rivera is checked in" })).toBeVisible();
  await page.getByRole("button", { name: "Open the door" }).click();
  await expect(page.getByText("The door is open.")).toBeVisible();
  await expectAccessible(page, "check-in with the door");
  // Three openings reached the stand-in Kisi in this test (owner's try, member, staff).
  const count = (await (await page.request.get("http://127.0.0.1:3196/unlocks")).json()).count as number;
  expect(count).toBeGreaterThanOrEqual(3);
});
