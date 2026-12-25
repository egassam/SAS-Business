import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

// Fake data only.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const today = () => new Date().toISOString().slice(0, 10);

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  await noHorizontalScroll(page);
}

test("HR: a new employee fills in their packet from a link, and the owner finishes the I-9 and adds them to payroll", async ({ page, browser }) => {
  test.setTimeout(180_000);
  page.on("dialog", (d) => d.accept());
  await massagePractice(page);

  // HR is in More for the owner, in every business.
  await page.getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^HR/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "HR" })).toBeVisible();
  await check(page, "hr home empty");

  // The app's documents are there to change.
  await page.getByRole("link", { name: "Documents to sign" }).click();
  await expect(page.getByRole("heading", { name: "Offer letter", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Independent contractor agreement" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Confidentiality agreement (contractor)" })).toBeVisible();
  await check(page, "hr documents");
  await page.getByRole("link", { name: "← HR" }).click();

  // Start a packet for an employee.
  await page.getByRole("link", { name: "Start a new-hire packet" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Jordan Lee");
  await page.getByLabel("Email", { exact: true }).fill("jordan.fake@example.com");
  await page.getByLabel("Job title (optional)").fill("Massage therapist");
  await page.getByLabel("Start date").fill(plusDays(today(), 7));
  await page.getByLabel("State they work in").selectOption("KS");
  await page.getByLabel("Hourly rate ($)").fill("25");
  await expect(page.getByRole("checkbox", { name: /Offer letter/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Independent contractor agreement/ })).toHaveCount(0);
  await check(page, "hr new packet");
  await page.getByRole("button", { name: "Get the link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Packet ready" })).toBeVisible();
  const link = await page.getByLabel(/Link for Jordan Lee/).inputValue();
  expect(link).toContain("/hr-packet#");
  await check(page, "hr packet ready");

  // The new hire, on their own phone, with no sign-in.
  const hire = await browser.newContext({ ...test.info().project.use });
  const h = await hire.newPage();
  await h.goto(link);
  await expect(h.getByRole("heading", { level: 1, name: "Your new-hire paperwork" })).toBeVisible();
  await expect(h.getByText(/Welcome, Jordan!/)).toBeVisible();
  await check(h, "hr hire page");

  // Sending with nothing filled in lists each problem, linked to its field.
  await h.getByRole("button", { name: "Sign and send" }).click();
  const summary = h.getByRole("alert").filter({ hasText: "Please check" });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("Enter your street address.");
  await expect(summary).toContainText("Social Security number");
  await check(h, "hr hire page errors");

  await h.getByLabel("Street address").fill("1 Test Way");
  await h.getByLabel("City").fill("Faketown");
  await h.getByLabel("ZIP code").fill("66502");
  await h.getByLabel("Phone", { exact: true }).first().fill("785-555-0100");
  await h.getByLabel("Date of birth").fill("1990-04-01");
  // It saves as they go: closing the page and opening the link again picks up where they were.
  await h.getByLabel("Social Security number").fill("123-45-6789");
  await expect(h.getByText("Saved. You can close this page and finish later with the same link.")).toBeVisible();
  await h.goto("about:blank");
  await h.goto(link);
  await expect(h.getByText(/Welcome back\. What you filled in before is below/)).toBeVisible();
  await expect(h.getByLabel("City")).toHaveValue("Faketown");
  await expect(h.getByLabel("Date of birth")).toHaveValue("1990-04-01");
  await expect(h.getByLabel("Social Security number")).toHaveValue("");
  await check(h, "hr hire page picked up again");
  const emergency = h.getByRole("group", { name: "Emergency contact" });
  await emergency.getByLabel("Name").fill("Sam Lee");
  await emergency.getByLabel("Phone").fill("785-555-0101");
  await h.getByLabel("Social Security number").fill("123-45-6789");
  await h.getByRole("radio", { name: FILING_SINGLE }).check();
  await h.getByRole("radio", { name: /1\. A citizen of the United States/ }).check();
  await h.getByLabel("Routing number").fill("123456780");
  await h.getByLabel("Account number").fill("000123456789");
  await h.getByLabel("License or certification: expiration date (optional)").fill(plusDays(today(), 400));
  await h.getByLabel("Add a photo or PDF").setInputFiles({ name: "license.png", mimeType: "image/png", buffer: PNG });
  await expect(h.getByText(/Added, expires/)).toBeVisible();
  for (const box of await h.getByRole("checkbox", { name: /I have read and agree/ }).all()) await box.check();
  await h.getByRole("checkbox", { name: /Under penalties of perjury/ }).check();
  await h.getByLabel("Your full name").fill("Jordan Fake Lee");
  await h.getByRole("button", { name: "Sign and send" }).click();
  await expect(h.getByRole("heading", { name: "Thank you, your paperwork is sent" })).toBeFocused();
  await check(h, "hr hire page sent");
  // No horizontal scroll on the smallest phone.
  await h.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(h);
  await hire.close();

  // Back to the owner: review, I-9 Section 2, new-hire report, payroll.
  await page.getByRole("link", { name: "Open the packet" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Ready for you to review" })).toBeVisible();
  await expect(page.getByText("123-45-6789")).toHaveCount(0);
  const tax = page.getByRole("region", { name: "Tax forms (W-4)" });
  await expect(tax.getByText("•••-••-6789")).toBeVisible();
  await check(page, "hr packet review");
  await tax.getByRole("button", { name: "Show" }).click();
  await expect(tax.getByText("123456789")).toBeVisible();

  const i9 = page.getByRole("region", { name: "Form I-9, Section 2 (yours)" });
  await i9.getByRole("radio", { name: /One from List B and one from List C/ }).check();
  const listB = i9.getByRole("group", { name: /List B document/ });
  await listB.getByLabel("Document", { exact: true }).selectOption("Driver's license");
  await listB.getByLabel("Issued by").fill("Kansas");
  await listB.getByLabel("Document number").fill("K00-00-0000");
  const listC = i9.getByRole("group", { name: /List C document/ });
  await listC.getByLabel("Document", { exact: true }).selectOption("Social Security card (unrestricted)");
  await listC.getByLabel("Issued by").fill("SSA");
  await listC.getByLabel("Document number").fill("fake");
  await i9.getByLabel("Your name").fill("Casey Therapist");
  await i9.getByLabel("Your title").fill("Owner");
  await i9.getByRole("button", { name: "Save Section 2" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "need attention" })).toBeVisible();
  await expect(i9.getByText("Check the box to confirm")).toBeVisible();
  await i9.getByRole("checkbox", { name: /I attest that I have examined/ }).check();
  await i9.getByRole("button", { name: "Save Section 2" }).click();
  await expect(page.getByText("Form I-9, Section 2 saved.")).toBeVisible();

  const report = page.getByRole("region", { name: "New-hire report" });
  await expect(report.getByRole("link", { name: "Open Kansas's new-hire report site (opens in a new tab)" })).toHaveAttribute(
    "href",
    "https://www.dol.ks.gov/employers/employer-services/new-hire-reporting",
  );
  await report.getByRole("button", { name: "Mark as reported" }).click();
  await expect(page.getByText(/Reported to Kansas on/)).toBeVisible();

  await page.getByRole("button", { name: "Add Jordan Lee to payroll" }).click();
  await expect(page.getByText("Jordan Lee is in payroll.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Done" })).toBeVisible();
  await check(page, "hr packet done");
  await page.getByRole("link", { name: "Open them in payroll" }).click();
  await expect(page.getByLabel("Legal name")).toHaveValue("Jordan Lee");
  await expect(page.getByLabel("Hourly rate ($)")).toHaveValue("25.00");

  await page.goto("/hr");
  await expect(page.getByRole("link", { name: /Jordan Lee/ })).toBeVisible();
  await check(page, "hr home");
});

const FILING_SINGLE = /Single or married filing separately/;

test("HR: a 1099 contractor's packet asks for a W-9 and insurance, and works at 320px and with 200% text", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.goto("/hr/new");
  await page.getByRole("radio", { name: "1099 contractor" }).check();
  await page.getByLabel("Name", { exact: true }).fill("Pat Fake");
  await page.getByLabel("Email", { exact: true }).fill("pat.fake@example.com");
  await page.getByLabel("Start date").fill(plusDays(today(), 3));
  await page.getByLabel("State they work in").selectOption("KS");
  await page.getByLabel("Per service ($)").fill("30");
  await expect(page.getByRole("checkbox", { name: /Independent contractor agreement/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Confidentiality agreement/ })).toHaveCount(1);
  await expect(page.getByRole("checkbox", { name: /Confidentiality agreement \(contractor\)/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Offer letter/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Get the link" }).click();
  const link = await page.getByLabel(/Link for Pat Fake/).inputValue();

  const hire = await browser.newContext({ ...test.info().project.use });
  const h = await hire.newPage();
  await h.goto(link);
  await expect(h.getByRole("heading", { name: "Your tax details (Form W-9)" })).toBeVisible();
  await expect(h.getByRole("heading", { name: /Form W-4/ })).toHaveCount(0);
  await expect(h.getByText("$30.00 per service")).toBeVisible();
  await h.getByRole("radio", { name: /LLC \(taxed as/ }).check();
  await expect(h.getByRole("radio", { name: "My business's EIN" })).toBeChecked();
  await expect(h.getByRole("group", { name: "Copies Pat Fake needs" }).or(h.getByRole("region", { name: /Copies/ }))).toContainText("Liability insurance");
  await check(h, "hr contractor page");
  await h.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(h);
  await h.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(h);
  await hire.close();

  await page.goto("/hr");
  await expect(page.getByRole("link", { name: /Pat Fake.*1099 contractor/ })).toBeVisible();
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
});
