import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

async function checkOut(page: Page, client: string) {
  await page.getByRole("button", { name: new RegExp(client) }).first().click();
  await page.getByRole("link", { name: "Check out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check out" })).toBeVisible();
  await page.getByRole("button", { name: /^Complete sale/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt/ })).toBeVisible();
}

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("rewards, birthday and referral, automatic emails, and the home screen card", async ({ page }) => {
  test.setTimeout(180_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const nav = page.getByRole("navigation", { name: "Main" });

  // Rewards: $20 every 2nd visit, $10 for a referral.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Rewards/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rewards" })).toBeVisible();
  await page.getByRole("checkbox", { name: /Reward regular clients/ }).check();
  await page.getByLabel("Every how many visits").fill("2");
  await page.getByLabel("Reward in dollars", { exact: true }).fill("20");
  await page.getByRole("checkbox", { name: /Reward clients who refer someone/ }).check();
  await page.getByLabel("Referral reward in dollars").fill("10");
  await page.getByRole("button", { name: "Save rewards" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rewards saved." })).toBeVisible();
  await expectAccessible(page, "rewards");

  // Two clients; Sam referred Jamie, whose birthday is March 14.
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  for (const name of ["Sam Lee", "Jamie Rivera"]) {
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: /^Add / }).click();
    await expect(page.getByRole("status").filter({ hasText: `${name} was added.` })).toBeVisible();
  }
  await page.getByRole("link", { name: "Jamie Rivera" }).click();
  const extras = page.getByRole("region", { name: "Birthday and referral" });
  await expect(extras).toContainText("Not added");
  await extras.getByRole("button", { name: "Change Jamie Rivera's birthday or referral" }).click();
  await extras.getByLabel("Birthday (optional)").fill("2/30");
  await extras.getByRole("button", { name: "Save" }).click();
  await expect(extras.getByText("Enter the birthday as month and day, like 3/14.").first()).toBeVisible();
  await expect(extras.getByLabel("Birthday (optional)")).toHaveAttribute("aria-invalid", "true");
  await extras.getByLabel("Birthday (optional)").fill("3/14");
  await extras.getByLabel("Referred by (optional)").selectOption({ label: "Sam Lee" });
  await expectAccessible(page, "client birthday and referral form");
  await extras.getByRole("button", { name: "Save" }).click();
  await expect(extras).toContainText("March 14");
  await expect(extras).toContainText("Sam Lee");
  await expectAccessible(page, "client birthday and referral");

  // Jamie's first visit: Sam gets the referral reward. The second: Jamie's loyalty reward.
  await bookAppointment(page, { client: "Jamie Rivera", date: today, time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await checkOut(page, "Jamie Rivera");
  await expect(page.getByText("The client who referred them earned a $10.00 referral reward")).toBeVisible();
  await bookAppointment(page, { client: "Jamie Rivera", date: today, time: "13:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await page.getByRole("button", { name: /1:00 PM.*Jamie Rivera/ }).click();
  await page.getByRole("link", { name: "Check out" }).click();
  await page.getByRole("button", { name: /^Complete sale/ }).click();
  await expect(page.getByText("Jamie Rivera earned a $20.00 loyalty reward, added to their account credit.")).toBeVisible();
  await expectAccessible(page, "receipt with a reward");

  // Automatic emails: ready-written, and they need email set up first.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Automatic emails/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Automatic emails" })).toBeVisible();
  const missYou = page.getByRole("form", { name: /We miss you/ });
  await expect(page.getByRole("form", { name: /Thanks for your first visit/ })).toBeVisible();
  await expect(page.getByRole("form", { name: /Happy birthday/ })).toBeVisible();
  await missYou.getByText("Wording").click();
  await expect(missYou.getByLabel("Subject")).toHaveValue("We miss you, {first name}!");
  await missYou.getByLabel("Days past their usual time").selectOption("14");
  await missYou.getByRole("checkbox", { name: "Send automatically" }).check();
  await expectAccessible(page, "automatic emails");
  await missYou.getByRole("button", { name: "Save" }).click();
  await expect(missYou.getByRole("alert")).toContainText(/Set up email first|mailing address/);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // The home screen: Riley is past their usual time.
  await bookAppointment(page, { client: "Riley Park", newClient: true, date: plusDays(today, -63), time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await bookAppointment(page, { client: "Riley Park", date: plusDays(today, -35), time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  const card = page.getByRole("region", { name: "1 client to bring back" });
  await expect(card).toContainText("1 past their usual time");
  await expectAccessible(page, "home with bring-back card");
  await card.getByRole("link", { name: "See who" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bring clients back" })).toBeVisible();
});
