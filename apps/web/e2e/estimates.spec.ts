import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { FAKE_STRIPE_JS } from "./fake-stripe";
import { mailTo, plusDays } from "./helpers";
import { check, cleaning, sql } from "./workout-helpers";

/** Estimates (owner, 2026-12-24): made, emailed, approved with an extra, deposit by card, then booked and invoiced. Fake data only. */
const snap = async (page: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-estimate-${name}.png`, fullPage: true });
};
const HOME = "12 Oak St, Manhattan, KS 66502";
const RENTAL = "88 Elm Ave, Manhattan, KS 66503";
/** The newest private link emailed to them. */
const linkIn = (email: string) => mailTo(email).map((m) => /https:\/\/app\.example\.com(\/estimate#[\w-]+)/.exec(m.replace(/=23/g, "#"))?.[1]).filter(Boolean).at(-1);

test("an estimate goes from draft to approved, paid deposit, booked job and invoice", async ({ page, browser }, info) => {
  test.setTimeout(170_000);
  page.setDefaultTimeout(15_000);
  const t = await cleaning(page);
  const ownerEmail = (await (await page.request.get("/api/auth/me")).json()).user.email as string;
  await t.send("PUT", "/stripe", { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
  await t.send("POST", `/clients/${t.clientId}/addresses`, { label: "Home", address: HOME });
  await t.send("POST", `/clients/${t.clientId}/addresses`, { label: "Rental", address: RENTAL });

  await page.goto("/more");
  await page.getByRole("link", { name: /^Estimates/ }).click();
  await expect(page.getByText("No estimates here yet.")).toBeVisible();
  await expect(page.getByLabel("New estimates are good for")).toHaveValue("30");
  await page.getByLabel("Remind the client").selectOption({ label: "After 5 days" });
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await check(page, "the estimates list");
  await page.getByRole("link", { name: "New estimate" }).click();

  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose who the estimate is for.");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Jamie Rivera" });
  await expect(page.getByLabel("Where the work is done (optional)")).toHaveValue(HOME);
  await page.getByLabel("Choose one of their addresses").selectOption({ label: `Rental: ${RENTAL}` });
  await page.getByLabel("Service, line 1").selectOption({ label: "House cleaning ($120.00)" });
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Service, line 2").selectOption("other");
  await page.getByLabel("What it is, line 2").fill("Inside the windows");
  await page.getByLabel("Price in dollars, line 2").fill("40");
  await page.getByLabel("Line 2 is an optional extra the client can add").check();
  await page.getByLabel("Deposit to start").selectOption("percent");
  await page.getByLabel("Percent", { exact: true }).fill("25");
  await page.getByLabel("Message on the estimate").fill("We can start next week.");
  await check(page, "making an estimate");
  await snap(page, info, "edit");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Draft estimate" })).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Email it to")).toHaveValue(t.email);
  await check(page, "sending an estimate");
  await page.getByRole("button", { name: "Send by email" }).click();
  await expect(page.getByRole("status").filter({ hasText: `The estimate was emailed to ${t.email}.` })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "EST-0001" })).toBeVisible();
  const id = page.url().split("/estimates/")[1]!.split("?")[0]!;

  // The client: reads it, adds the extra, approves, and pays the deposit.
  await expect.poll(() => linkIn(t.email)).toBeTruthy();
  const context = await browser.newContext({ ...info.project.use });
  const client = await context.newPage();
  client.setDefaultTimeout(15_000);
  await client.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await client.goto(linkIn(t.email)!);
  await expect(client.getByRole("heading", { level: 1, name: "Estimate from Bright Fake Cleaning" })).toBeVisible();
  await expect(client.getByText(RENTAL)).toBeVisible();
  await client.getByRole("button", { name: "Approve $120.00" }).click();
  await expect(client.getByText("Type your full name.")).toBeVisible();
  await expect(client.getByLabel("Your full name")).toBeFocused();
  await client.getByLabel("Inside the windows: add $40.00").check();
  await expect(client.getByRole("button", { name: "Approve $160.00" })).toBeVisible();
  await check(client, "the client's estimate");
  await snap(client, info, "client");
  await client.getByRole("button", { name: "Decline" }).click();
  await expect(client.getByLabel("Anything you'd like to say? (optional)")).toBeVisible();
  await check(client, "declining an estimate");
  await client.getByRole("button", { name: "Go back" }).click();
  await client.getByLabel("Your full name").fill("Jamie Rivera");
  await client.getByRole("button", { name: "Approve $160.00" }).click();
  await expect(client.getByRole("heading", { name: "Thank you! It's approved." })).toBeFocused();
  await expect(client.getByText("A copy is on its way by email.")).toBeVisible();
  await client.getByLabel("Card number").fill("4242 4242 4242 4242");
  await check(client, "paying the deposit");
  await snap(client, info, "deposit");
  await client.getByRole("button", { name: "Pay the $40.00 deposit" }).click();
  await expect(client.getByText("Your $40.00 deposit is paid.")).toBeFocused();
  await client.reload();
  await expect(client.getByRole("heading", { name: "This estimate is approved" })).toBeVisible();
  await context.close();

  // The owner hears by email and on Home, then books the job.
  await expect.poll(() => mailTo(ownerEmail).filter((m) => m.includes("Subject: Estimate EST-0001 was approved: $160.00")).length).toBe(1);
  expect(mailTo(ownerEmail).join("")).not.toMatch(/Jamie|Elm Ave/);
  await page.goto("/");
  const note = page.getByRole("region", { name: "Estimates answered" });
  await expect(note).toContainText("Approved, $160.00, $40.00 deposit paid");
  await check(page, "Home with an answered estimate");
  await snap(page, info, "home");
  await note.getByRole("link", { name: /^Book or invoice it/ }).click();
  await expect(page.getByText(/^Approved .* by Jamie Rivera\./)).toBeVisible();
  await check(page, "an approved estimate");
  await snap(page, info, "approved");
  await page.getByRole("link", { name: "Book the job" }).click();
  await expect(page.getByLabel("Client", { exact: true }).locator("option:checked")).toHaveText("Jamie Rivera");
  await expect(page.getByLabel("Job address").locator("option:checked")).toContainText("Rental: 88 Elm Ave");
  const day = plusDays(t.today, 3);
  await page.getByLabel("Date", { exact: true }).fill(day);
  await page.getByLabel("Start time").fill("10:00");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(t.email).filter((m) => m.includes(`Where: ${RENTAL}`)).length).toBe(1);

  // And makes the invoice: the deposit comes off when it's sent.
  await page.goto(`/estimates/${id}`);
  await expect(page.getByRole("link", { name: /^Job booked: .* at 10:00 AM/ })).toBeVisible();
  await page.getByRole("button", { name: "Make the invoice" }).click();
  await expect(page.getByText("Their $40.00 deposit comes off when you send it.")).toBeVisible();
  await expect(page.getByRole("cell", { name: /Inside the windows/ })).toBeVisible();
  await check(page, "the invoice from an estimate");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Send by email" }).click();
  await expect(page.getByText("$120.00 still owed")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  await expect(note).toHaveCount(0);
});

test("the client declines, an expired one can't be approved, and the owner can mark one approved with a deposit paid by check", async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const t = await cleaning(page);
  const make = async () => (await t.send("POST", "/estimates", { clientId: t.clientId, workAddress: HOME, deposit: { kind: "amount", value: 5000 }, lines: [{ description: "Deep clean", quantityHundredths: 100, unitCents: 20000 }, { description: "Oven", quantityHundredths: 100, unitCents: 3000, optional: true }] })).id as string;
  const link = async (id: string) => ((await t.send("POST", `/estimates/${id}/send`, { how: "link" })).url as string).replace("https://app.example.com", "");
  const [declined, expired, called] = [await make(), await make(), await make()];
  const context = await browser.newContext({ ...info.project.use });
  const client = await context.newPage();
  client.setDefaultTimeout(15_000);
  await client.goto(await link(declined));
  await client.getByRole("button", { name: "Decline" }).click();
  await client.getByLabel("Your full name").fill("Jamie Rivera");
  await client.getByLabel("Anything you'd like to say? (optional)").fill("Maybe in spring");
  await client.getByRole("button", { name: "Yes, decline it" }).click();
  await expect(client.getByRole("heading", { name: "Thanks for letting us know" })).toBeVisible();
  const old = await link(expired);
  await sql("UPDATE estimates SET expires_on = '2020-01-01' WHERE id = $1", [expired]);
  await client.goto(old);
  await expect(client.getByRole("heading", { name: "This estimate has expired" })).toBeVisible();
  await expect(client.getByRole("button", { name: /Approve/ })).toHaveCount(0);
  await check(client, "an expired estimate");
  await client.goto("/estimate");
  await expect(client.getByRole("alert")).toContainText("This link is not complete.");
  await context.close();

  await page.goto(`/estimates/${declined}`);
  await expect(page.getByText("Maybe in spring")).toBeVisible();
  await page.goto(`/estimates/${expired}`);
  await expect(page.getByText(/the client can't approve it/)).toBeVisible();
  await page.goto(`/estimates/${called}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Get a link to text them" }).click();
  await expect(page.getByLabel("The client's private link")).toHaveValue(/\/estimate#[\w-]{32}$/);
  await page.getByRole("button", { name: "They said yes" }).click();
  await page.getByRole("checkbox", { name: "Oven ($30.00)" }).check();
  await check(page, "marking an estimate approved");
  await page.getByRole("button", { name: "Mark approved for $230.00" }).click();
  await expect(page.getByRole("heading", { name: "What's next" })).toBeVisible();
  await page.getByRole("button", { name: "They paid another way" }).click();
  await page.getByLabel("Paid by").selectOption("check");
  await page.getByRole("button", { name: "Record $50.00" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The $50.00 deposit is recorded." })).toBeVisible();
  await page.getByRole("button", { name: "Give the deposit back" }).click();
  await check(page, "giving a deposit back");
  await page.getByRole("button", { name: "Yes, give it back" }).click();
  await expect(page.getByText(/\$50\.00 was given back/)).toBeVisible();
});
