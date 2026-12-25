import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, mailTo, massagePractice, plusDays, uid } from "./helpers";

// Fake data only.
const today = () => new Date().toISOString().slice(0, 10);

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Accessible in light and dark, and no sideways scrolling, at 320px and with 200% text. */
async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  await noHorizontalScroll(page);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

test("job offer: emailed, asked about, changed, accepted, then the new-hire packet is filled in from it", async ({ page, browser }) => {
  test.setTimeout(180_000);
  page.on("dialog", (d) => d.accept());
  await massagePractice(page);
  await page.goto("/email");
  await page.getByRole("radio", { name: "Other" }).check();
  await page.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await page.getByLabel("Email password").fill("test-password");
  await page.getByLabel("Outgoing mail server (SMTP)").fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port" }).fill("2526");
  await page.getByRole("checkbox", { name: /Use SSL/ }).uncheck();
  await page.getByLabel("Name clients see").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Save email account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved." })).toBeVisible();

  await page.goto("/hr");
  await page.getByRole("link", { name: "Make an offer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Make an offer" })).toBeVisible();

  // Sending with nothing filled in lists each problem.
  await page.getByRole("button", { name: "Email the offer" }).click();
  const summary = page.getByRole("alert").filter({ hasText: "Please check" });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("Enter what the offer pays.");
  await check(page, "offer form with problems");

  const email = `jordan${uid()}@example.com`;
  await page.getByLabel("Name", { exact: true }).fill("Jordan Lee");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Job title").fill("Massage therapist");
  await page.getByLabel("Start date").fill(plusDays(today(), 21));
  await page.getByLabel("State they'll work in").selectOption("KS");
  await page.getByLabel("Schedule (optional)").fill("Part time, 20 hours a week");
  await page.getByLabel("Where they'll work (optional)").fill("12 Test St");
  await page.getByLabel("Hourly rate ($)").fill("25");
  await page.getByLabel("Benefits and extras (optional)").fill("5 days off a year");
  await page.getByLabel("What the offer depends on (optional)").fill("A current license");
  await page.getByLabel("Personal note (optional)").fill("We loved meeting you!");
  await page.getByLabel("Attach a PDF (optional)").setInputFiles({ name: "Job description.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% fake job description\n") });
  await expect(page.getByRole("region", { name: "What they'll read" })).toContainText("$25.00 an hour");
  await page.getByText("Read the letter").click();
  await expect(page.getByRole("region", { name: "What they'll read" })).toContainText("Dear Jordan Lee,");
  await check(page, "offer form");
  await page.getByRole("button", { name: "Email the offer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Offer sent" })).toBeVisible();
  const link = await page.getByLabel("Link for Jordan Lee").inputValue();
  expect(mailTo(email).at(-1)).toContain("Your job offer from");
  await check(page, "offer sent");

  // Jordan, on their own phone, with no sign-in.
  const theirs = await browser.newContext({ ...test.info().project.use });
  const h = await theirs.newPage();
  await h.goto(link);
  await expect(h.getByRole("heading", { level: 1, name: "Your job offer" })).toBeVisible();
  await expect(h.getByText("We loved meeting you!")).toBeVisible();
  await expect(h.getByText("5 days off a year")).toBeVisible();
  await expect(h.getByRole("button", { name: /Open the attached PDF/ })).toBeVisible();
  await check(h, "the offer page");
  await h.getByRole("button", { name: "Decline the offer" }).click();
  await check(h, "declining");
  await h.getByRole("button", { name: "Go back" }).click();
  await h.getByRole("button", { name: "Ask a question or for a change" }).click();
  await expect(h.getByRole("heading", { name: "Ask a question" })).toBeFocused();
  await h.getByRole("button", { name: "Send my question" }).click();
  await expect(h.getByText("Type your question.")).toBeVisible();
  await h.getByLabel("Your question, or what you'd like changed").fill("Could it be $28 an hour?");
  await check(h, "asking");
  await h.getByRole("button", { name: "Send my question" }).click();
  await expect(h.getByText("Your question was sent.")).toBeVisible();

  // The owner sees it and changes the offer.
  await page.goto("/hr");
  await expect(page.getByRole("region", { name: "Offers" })).toContainText("They asked a question");
  await check(page, "hr home with an offer");
  await page.getByRole("link", { name: /Jordan Lee/ }).click();
  await expect(page.getByRole("region", { name: "Messages" })).toContainText("Could it be $28 an hour?");
  await check(page, "the owner's offer");
  await page.getByRole("link", { name: "Change the offer" }).click();
  await expect(page.getByLabel("Hourly rate ($)")).toHaveValue("25.00");
  await expect(page.getByRole("checkbox", { name: /Keep the attached PDF/ })).toBeChecked();
  await page.getByLabel("Hourly rate ($)").fill("28");
  await page.getByLabel("Message to them (optional)").fill("Yes, we can do $28.");
  await check(page, "changing an offer");
  await page.getByRole("button", { name: "Email the offer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Offer sent" })).toBeVisible();
  const newLink = await page.getByLabel("Link for Jordan Lee").inputValue();
  expect(mailTo(email)).toHaveLength(2);

  // The old link has stopped; the new one has the new pay, and is accepted.
  const old = await theirs.newPage();
  await old.goto(link);
  await expect(old.getByRole("alert")).toContainText("This link no longer works.");
  await check(old, "an old offer link");
  const n = await theirs.newPage();
  await n.goto(newLink);
  await expect(n.getByRole("region", { name: "The offer", exact: true })).toContainText("$28.00 an hour");
  await expect(n.getByText("Yes, we can do $28.")).toBeVisible();
  await n.getByRole("button", { name: "Accept the offer" }).click();
  await n.getByRole("button", { name: "Sign and accept" }).click();
  await expect(n.getByRole("alert").filter({ hasText: "Please check" })).toBeFocused();
  await n.getByRole("radio", { name: "Draw my signature" }).check();
  await check(n, "accepting, with problems");
  await n.getByRole("radio", { name: "Type my name" }).check();
  await n.getByRole("checkbox", { name: /I accept/ }).check();
  await n.getByLabel("Your full name").fill("Jordan Lee");
  await n.getByRole("button", { name: "Sign and accept" }).click();
  await expect(n.getByRole("heading", { name: "You accepted this offer" })).toBeFocused();
  await expect(n.getByText(/Accepted and signed by/)).toBeVisible();
  await check(n, "accepted");
  await theirs.close();

  // One tap to the packet, already filled in, without the offer letter again.
  await page.goto("/hr");
  await page.getByRole("link", { name: /Jordan Lee.*Accepted/ }).click();
  await expect(page.getByRole("region", { name: "What they accepted" })).toContainText("Accepted and signed by");
  await expect(page.getByRole("button", { name: "Delete the offer" })).toHaveCount(0);
  await check(page, "an accepted offer");
  await page.getByRole("link", { name: "Send the new-hire paperwork" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Jordan Lee");
  await expect(page.getByLabel("Hourly rate ($)")).toHaveValue("28.00");
  await expect(page.getByRole("checkbox", { name: /Confidentiality agreement/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Offer letter/ })).toHaveCount(0);
  await check(page, "a packet from an offer");
  await page.getByRole("button", { name: "Email them the link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Packet ready" })).toBeVisible();
  await expect(page.getByText(`The link was emailed to ${email}.`)).toBeVisible();
  expect(mailTo(email).at(-1)).toContain("new-hire paperwork");
  await page.getByRole("link", { name: "Open the packet" }).click();
  await page.getByRole("link", { name: "Open the offer they accepted" }).click();
  await expect(page.getByRole("heading", { name: "Accepted, paperwork started" })).toBeVisible();
});

test("contractor offer: no employee terms, declined with a reason, and an offer can be closed", async ({ page, browser }) => {
  test.setTimeout(120_000);
  page.on("dialog", (d) => d.accept());
  await massagePractice(page);
  await page.goto("/hr/offers/new");
  await page.getByRole("radio", { name: "1099 contractor" }).check();
  await expect(page.getByLabel(/Benefits/)).toHaveCount(0);
  await expect(page.getByLabel(/report to/)).toHaveCount(0);
  await page.getByLabel("Name", { exact: true }).fill("Pat Fake");
  await page.getByLabel("Email", { exact: true }).fill("pat.fake@example.com");
  await page.getByLabel("Kind of work").fill("massage therapy");
  await page.getByLabel("Start date").fill(plusDays(today(), 21));
  await page.getByLabel("State they'll work in").selectOption("KS");
  await page.getByLabel("Per service ($)").fill("40");
  await page.getByRole("button", { name: "Get a link to send myself" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Offer ready" })).toBeVisible();
  const link = await page.getByLabel("Link for Pat Fake").inputValue();
  const theirs = await browser.newContext({ ...test.info().project.use });
  const h = await theirs.newPage();
  await h.goto(link);
  await expect(h.getByRole("heading", { level: 1, name: "Your offer of work" })).toBeVisible();
  await expect(h.getByText(/independent contractor, not an employee/)).toBeVisible();
  await h.getByRole("button", { name: "Decline the offer" }).click();
  await h.getByLabel("Reason (optional)").fill("The dates don't work");
  await h.getByRole("button", { name: "Decline the offer" }).click();
  await expect(h.getByRole("heading", { name: "You declined this offer" })).toBeFocused();
  await check(h, "declined");
  await theirs.close();

  await page.getByRole("link", { name: "Open the offer" }).click();
  await expect(page.getByRole("region", { name: "Messages" })).toContainText("The dates don't work");
  await check(page, "a declined offer");
  await page.getByRole("button", { name: "Close the offer" }).click();
  await expect(page.getByText("The offer is closed.")).toBeVisible();
  await page.goto("/hr");
  await page.getByText("Past offers (1)").click();
  await expect(page.getByRole("link", { name: /Pat Fake/ })).toBeVisible();
  await check(page, "past offers");

  // Deleting one takes it away for good.
  await page.getByRole("link", { name: /Pat Fake/ }).click();
  await page.getByRole("button", { name: "Delete the offer" }).click();
  await expect(page.getByText("Pat Fake's offer was deleted.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Pat Fake/ })).toHaveCount(0);
  await check(page, "hr home after deleting");
});
