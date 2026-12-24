import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays, uid } from "./helpers";

const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mailTo = (address: string) =>
  readdirSync(mailDir)
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${address}`));

async function snap(page: Page, info: TestInfo, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png` });
}

test("sells a scheduled gift certificate, emails it, and uses part of it for a massage", async ({ page }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const avery = `avery.${info.project.name}.${uid()}@example.com`;

  // Email set up against the local test mail server.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Email and reminders/ }).click();
  await page.getByRole("radio", { name: "Something else" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("x");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  // Sell a $100 gift certificate, emailed on a chosen morning.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "New sale" }).click();
  await page.getByRole("button", { name: "Sell a gift certificate" }).click();
  await page.getByRole("button", { name: "$100" }).click();
  await page.getByLabel("For (recipient's name)").fill("Avery Stone");
  await page.getByLabel("From", { exact: true }).fill("Jamie Rivera");
  await page.getByLabel("Message (optional)").fill("Happy birthday! Enjoy a relaxing massage.");
  // The preview follows along: design, the words at the top, and what it's good for.
  const preview = page.getByRole("region", { name: "How it will look" });
  await expect(preview).toContainText("$100.00");
  await expect(preview).toContainText("For Avery Stone · From Jamie Rivera");
  await page.getByRole("radio", { name: /Floral/ }).check();
  await expect(preview).toContainText("Just for You");
  await page.getByLabel("Words at the top", { exact: true }).selectOption("Happy Birthday");
  await expect(preview).toContainText("Happy Birthday");
  await page.getByLabel("Words at the top", { exact: true }).selectOption("__own");
  await expect(page.getByLabel("Your words at the top")).toBeFocused();
  await page.getByLabel("Your words at the top").fill("Happy 40th, Avery");
  await expect(preview).toContainText("Happy 40th, Avery");
  await page.getByLabel("Good for (optional)").selectOption({ label: "60-minute massage" });
  await expect(preview).toContainText("Good for a 60-minute massage");
  await snap(page, info, "14-gift-preview");
  await page.getByRole("radio", { name: "Email it" }).check();
  await page.getByLabel("Recipient's email").fill(avery);
  await page.getByRole("radio", { name: "On a date and time" }).check();
  await page.getByLabel("Send on").fill(plusDays(today, 3));
  await page.getByLabel("At", { exact: true }).fill("08:00");
  await expectAccessible(page, "gift certificate form");
  await page.getByRole("button", { name: "Add gift certificate" }).click();
  await expect(page.getByText(/For Avery Stone, from Jamie Rivera · emailed/)).toBeVisible();
  await page.getByRole("radio", { name: "Cash", exact: true }).check();
  await page.getByRole("button", { name: "Complete sale · $100.00" }).click();

  // Not sent yet (it is scheduled); open it from the receipt and send it now instead.
  await expect(page.getByRole("heading", { level: 1, name: "Receipt #1" })).toBeVisible();
  expect(mailTo(avery)).toHaveLength(0);
  await page.getByRole("link", { name: /Print or email the \$100\.00 gift certificate for Avery Stone/ }).click();
  const card = page.getByRole("article", { name: "Printable gift certificate" });
  await expect(card).toContainText("$100.00");
  await expect(card).toContainText("Happy birthday! Enjoy a relaxing massage.");
  await expect(card).toContainText("Happy 40th, Avery");
  await expect(card).toContainText("Good for a 60-minute massage");
  await expect(page.getByRole("link", { name: "Download PDF" })).toHaveAttribute("href", /\/gift-certificates\/[0-9a-f-]+\/pdf$/);
  await expect(page.getByText(/Scheduled for/)).toBeVisible();
  const code = (await card.locator(".gift-code").innerText()).trim();
  expect(code).toMatch(/^GFT-/);
  await expectAccessible(page, "gift certificate");
  await snap(page, info, "15-gift-certificate");
  await page.getByRole("button", { name: "Email now" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Emailed to ${avery}.` })).toBeVisible();
  expect(mailTo(avery)).toHaveLength(1);
  expect(mailTo(avery)[0]).toContain(code);

  // Avery uses $90 of it for a massage; $10 stays on the certificate.
  await bookAppointment(page, { client: "Avery Stone", newClient: true, date: today, time: "14:00" });
  await page.getByRole("button", { name: /Avery Stone/ }).click();
  await page.getByRole("link", { name: "Check out" }).click();
  await page.getByLabel(/^Price for/).fill("90");
  await page.getByText("Pay with a gift certificate").click();
  await page.getByLabel("Gift certificate code").fill(code.toLowerCase().replace(/-/g, " "));
  await page.getByRole("button", { name: "Check balance" }).click();
  await expect(page.getByText(/Avery Stone's certificate has \$100\.00/)).toBeVisible();
  await page.getByRole("button", { name: "Use $90.00" }).click();
  await expect(page.getByText(/Gift certificate …\w{4} pays \$90\.00/)).toBeVisible();
  await expectAccessible(page, "checkout with gift certificate");
  await page.getByRole("button", { name: "Complete sale · $90.00" }).click();
  await expect(page.getByRole("article")).toContainText(`Paid by gift certificate …${code.slice(-4)}`);

  // Totals: $100 sold and owed, $90 used (earned), $10 still owed.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  const summary = page.getByRole("region", { name: "End of day" });
  await expect(summary).toContainText("Total taken in$100.00");
  await expect(summary).toContainText("Gift certificates sold (not yet earned)$100.00");
  await expect(summary).toContainText("Gift certificates used (earned)$90.00");
  await expect(summary).toContainText("Owed on gift certificates now$10.00");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Gift certificates/ }).click();
  await expect(page.getByRole("link", { name: /Avery Stone · \$10\.00 left of \$100\.00/ })).toBeVisible();
  await expectAccessible(page, "gift certificate list");
});

test("the gift helper suggests designs and words, and fills them in", async ({ page }, info) => {
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "New sale" }).click();
  await page.getByRole("button", { name: "Sell a gift certificate" }).click();
  // The new design groups are there.
  for (const name of ["Lavender", "Black and Gold", "Mother's Day", "Autumn"]) await expect(page.getByRole("radio", { name })).toBeVisible();
  await page.getByLabel("Message (optional)").fill("Our own words stay.");
  await page.getByLabel("Describe the occasion").fill("birthday, loves gardening");
  await page.getByRole("button", { name: "Suggest designs" }).click();
  const helper = page.getByRole("region", { name: "Need ideas?" });
  await expect(helper.getByRole("listitem")).toHaveCount(3);
  await snap(page, info, "15-gift-helper");
  await expectAccessible(page, "gift helper");
  await helper.getByRole("button", { name: "Use Celebrate" }).click();
  await expect(page.getByRole("radio", { name: "Celebrate" })).toBeChecked();
  const preview = page.getByRole("region", { name: "How it will look" });
  await expect(preview).toContainText("Happy Birthday");
  await expect(page.getByLabel("Message (optional)")).toHaveValue("Our own words stay.");
  // With the message empty, the idea fills it in.
  await page.getByLabel("Message (optional)").fill("");
  await helper.getByRole("button", { name: "Use Spring" }).click();
  await expect(page.getByRole("radio", { name: "Spring" })).toBeChecked();
  await expect(page.getByLabel("Message (optional)")).not.toHaveValue("");
  const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(width).toBeLessThanOrEqual(0);
});

test("gift certificates follow the business's state, and reports count income cash or accrual", async ({ page }, info) => {
  await massagePractice(page);
  await page.goto("/gift-certificates");
  await expect(page.getByRole("region", { name: "Expiration" })).toContainText("Choose your state");

  // The state is chosen under Branding.
  await page.goto("/branding");
  const where = page.getByRole("region", { name: "Where your business is" });
  await where.getByLabel("State").selectOption("KS");
  await expect(where.getByRole("status")).toContainText("Suggested for Kansas: gift certificates expire 5 years after purchase");
  await snap(page, info, "16-business-state");
  await expectAccessible(page, "business state");

  await page.goto("/gift-certificates");
  const expiration = page.getByRole("region", { name: "Expiration" });
  await expect(expiration).toContainText("Suggested for Kansas: gift certificates expire 5 years after purchase");
  // The owner chooses; the state's rule is only the suggestion.
  await expiration.getByLabel("Gift certificates sold from now on").selectOption("7");
  await expect(expiration.getByRole("status")).toContainText("expire 7 years after purchase");
  await expiration.getByLabel("Gift certificates sold from now on").selectOption("state");
  await expect(expiration.getByRole("status")).toContainText("expire 5 years after purchase");
  await expectAccessible(page, "gift certificate expiration");

  // Selling one shows the date it will expire, the same day 5 years from now.
  await page.goto("/checkout");
  await page.getByRole("button", { name: "Sell a gift certificate" }).click();
  const year = new Date().getFullYear() + 5;
  await expect(page.getByRole("region", { name: "How it will look" })).toContainText(new RegExp(`Expires \\w+ \\d+, ${year}\\.`));
  const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(width).toBeLessThanOrEqual(0);

  // A state that forbids expiration.
  await page.goto("/branding");
  await page.getByRole("region", { name: "Where your business is" }).getByLabel("State").selectOption("CA");
  await expect(page.getByRole("region", { name: "Where your business is" }).getByRole("status")).toContainText("Suggested for California: gift certificates never expire");

  // Cash or accrual, under Accounting.
  await page.goto("/accounting");
  const basis = page.getByRole("region", { name: "How income is counted" });
  await expect(basis.getByRole("radio", { name: /Accrual basis/ })).toBeChecked();
  await basis.getByRole("radio", { name: /Cash basis/ }).check();
  await expect(basis.getByRole("status")).toContainText("cash basis");
  await snap(page, info, "17-accounting-basis");
  await expectAccessible(page, "accounting basis");
});
