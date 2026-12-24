import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`));

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("email campaign: write a we-miss-you email, test it, send it; someone who said no doesn't get it", async ({ page }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  const { email } = await massagePractice(page);
  const run = `${info.project.name}.${uid()}`;
  const jamie = `jamie.${run}@example.com`;
  const pat = `pat.${run}@example.com`;

  // Two customers; Pat asked not to get these.
  for (const [name, address] of [["Jamie Rivera", jamie], ["Pat Morgan", pat]]) {
    await page.goto("/clients");
    await page.getByRole("button", { name: "Add a client" }).click();
    await page.getByLabel("Name").fill(name!);
    await page.getByLabel("Email (optional)").fill(address!);
    await page.getByRole("button", { name: /^Add / }).click();
    await expect(page.getByRole("status").filter({ hasText: `${name} was added.` })).toBeVisible();
  }
  await page.getByRole("link", { name: "Pat Morgan" }).click();
  await page.getByRole("checkbox", { name: /Specials and news by email/ }).click();
  await expect(page.getByRole("checkbox", { name: /Specials and news by email/ })).not.toBeChecked();

  // Email from the local test mail server.
  await page.goto("/email");
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("test-password");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  // Marketing → Email campaigns: the mailing address first.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Email campaigns/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Email campaigns" })).toBeVisible();
  await page.getByLabel("Mailing address on campaign emails").fill("12 Elm St, Springfield, IL 62701");
  await page.getByRole("button", { name: "Save address" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Mailing address saved." })).toBeVisible();
  await expectAccessible(page, "email campaigns");

  // A "we miss you" campaign to everyone.
  await page.getByRole("link", { name: "New campaign" }).click();
  await page.getByLabel("Start from an idea (optional)").selectOption({ label: "We miss you" });
  await expect(page.getByLabel("Subject")).toHaveValue("We miss you, {first name}!");
  await page.getByLabel("Button goes to").fill("https://nosasbusiness.com/book/healing-hands");
  await expect(page.getByRole("status").filter({ hasText: "Goes to" })).toContainText("Goes to 1 person. 1 said no to these emails.");
  const preview = page.getByRole("region", { name: "How it looks" });
  await expect(preview).toContainText("Subject: We miss you, Alex!");
  await expect(preview).toContainText("12 Elm St, Springfield, IL 62701");
  await expect(preview).toContainText('Reply with the word "unsubscribe"');
  await expectAccessible(page, "campaign editor");
  await noHorizontalScroll(page);

  // A test to the owner, then send.
  await page.getByLabel("Send a test to").fill(email);
  await page.getByRole("button", { name: "Send test" }).click();
  await expect(page.getByRole("status").filter({ hasText: `A test copy went to ${email}` })).toBeVisible();
  expect(mailTo(email).some((m) => m.includes("Test: We miss you"))).toBe(true);
  await page.getByRole("button", { name: "Send to 1 person" }).click();
  await page.getByRole("button", { name: "Yes, send it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sending to 1 person." })).toBeVisible();
  await expect.poll(() => mailTo(jamie).length, { timeout: 30_000 }).toBe(1);
  const mail = mailTo(jamie)[0]!;
  expect(mail).toContain("We miss you, Jamie!");
  expect(mail).toContain("12 Elm St, Springfield, IL 62701");
  expect(mail).toContain("List-Unsubscribe: <mailto:owner@example.com?subject=unsubscribe>");
  expect(mailTo(pat)).toHaveLength(0);
  await expect(page.getByRole("heading", { name: /Sent/ })).toBeVisible({ timeout: 15_000 });
  // The report: who it went to and when.
  const report = page.getByRole("region", { name: "Who it went to" });
  await expect(report.getByRole("listitem")).toHaveCount(1);
  await expect(report).toContainText(/Jamie Rivera\s*Sent .* at \d+:\d\d [AP]M/);
  await expectAccessible(page, "sent campaign");
  await noHorizontalScroll(page);

  // Listed as sent.
  await page.getByRole("link", { name: "Email campaigns" }).first().click();
  await expect(page.getByRole("link", { name: /We miss you, \{first name\}!/ })).toContainText("1 sent");

  // How often a client hears from the business: one a week, so Jamie would be left out of the next one.
  await page.getByLabel("Most marketing emails per client").selectOption({ label: "1 in 7 days" });
  await expect(page.getByRole("status").filter({ hasText: "Each client gets at most 1 marketing email in 7 days." })).toBeVisible();
  await expectAccessible(page, "email campaigns with a limit");
  await page.getByRole("link", { name: "New campaign" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Goes to" })).toContainText("1 already got as many marketing emails this week as you allow.");

  // Scheduled for a day and time; then taken back.
  await page.getByLabel("Button goes to").fill("https://nosasbusiness.com/book/healing-hands");
  await page.getByRole("radio", { name: "On a day and time I choose" }).check();
  await page.getByRole("button", { name: "Schedule it" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose the day and time it should go out.");
  await page.getByLabel("Day", { exact: true }).fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel("Time", { exact: true }).fill("10:30");
  await expectAccessible(page, "campaign, choosing when");
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Schedule it" }).click();
  const waiting = page.getByRole("region", { name: "Scheduled" });
  await expect(waiting).toContainText("at 10:30 AM, to whoever is in the group then.");
  await expectAccessible(page, "scheduled campaign");
  await waiting.getByRole("button", { name: "Change it or don't send it" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Campaign draft" })).toBeVisible();
});
