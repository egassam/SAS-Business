import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Each Books screen at 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const yearStart = `${today.slice(0, 4)}-01-01`;

// Fake data only.
test("books: chart of accounts, opening balances, a journal entry and undo, trial balance, general ledger, settings", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await page.goto("/accounting");
  await page.getByRole("link", { name: "Books", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Books" })).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The books match your reports." })).toBeVisible();
  await expectAccessible(page, "books home");
  await narrowAndZoomed(page);

  // Chart of accounts: add a savings account for an equipment loan, rename it; the app's own accounts keep their number.
  await page.getByRole("link", { name: /Chart of accounts/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chart of accounts" })).toBeVisible();
  await page.getByLabel("Number").fill("2710");
  await page.getByLabel("Name").fill("Table loan");
  await page.getByLabel("Kind of account").selectOption("liability");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added 2710 Table loan." })).toBeVisible();
  await page.getByRole("button", { name: "Change 2710 Table loan" }).click();
  await page.getByRole("form", { name: "Change 2710 Table loan" }).getByLabel("Name").fill("Massage table loan");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved 2710 Massage table loan." })).toBeVisible();
  await page.getByRole("button", { name: "Change 1050 Cash drawer" }).click();
  await expect(page.getByText("its number stays 1050")).toBeVisible();
  await expectAccessible(page, "chart of accounts, changing an app account");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await narrowAndZoomed(page);

  // Opening balances: $2,500 in checking and $800 owed on the table loan.
  await page.goto("/accounting/books/opening");
  await expect(page.getByRole("heading", { level: 1, name: "Opening balances" })).toBeVisible();
  await page.getByLabel("Books start on").fill(yearStart);
  await page.getByLabel("Account").selectOption({ label: "1000 Checking" });
  await page.getByLabel("Amount in dollars").fill("2500");
  await page.getByRole("button", { name: "Add another balance" }).click();
  const second = page.getByRole("group", { name: "Balance 2" });
  await second.getByLabel("Account").selectOption({ label: "2710 Massage table loan" });
  await second.getByLabel("Amount in dollars").fill("800");
  await expectAccessible(page, "opening balances");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Save opening balances" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Opening balances saved" })).toBeVisible();

  // A journal entry: $100 from checking into the cash drawer. Unbalanced first, then right.
  await page.goto("/accounting/books/new-entry");
  await expect(page.getByRole("heading", { level: 1, name: "New journal entry" })).toBeVisible();
  await page.getByLabel("Memo (optional)").fill("Float for the drawer");
  const l1 = page.getByRole("group", { name: "Line 1" });
  const l2 = page.getByRole("group", { name: "Line 2" });
  await l1.getByLabel("Account").selectOption({ label: "1050 Cash drawer" });
  await l1.getByLabel("Debit").fill("100");
  await l2.getByLabel("Account").selectOption({ label: "1000 Checking" });
  await l2.getByLabel("Credit").fill("90");
  await expect(page.getByText("Off by $10.00")).toBeVisible();
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Debits ($100.00) must equal credits ($90.00)." })).toBeVisible();
  await expectAccessible(page, "new journal entry with an error");
  await narrowAndZoomed(page);
  await l2.getByLabel("Credit").fill("100");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $100.00" })).toBeVisible();

  // Trial balance: checking $2,400, drawer $100, loan $800, opening balance equity $1,700.
  await page.goto("/accounting/books/trial-balance");
  await expect(page.getByRole("heading", { level: 1, name: "Trial balance" })).toBeVisible();
  await expect(page.getByRole("row", { name: /1000 Checking/ })).toContainText("$2,400.00");
  await expect(page.getByRole("row", { name: /3950 Opening balance equity/ })).toContainText("$1,700.00");
  await expect(page.getByRole("row", { name: /Total/ })).toContainText("$2,500.00");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download for Excel (CSV)" }).click();
  expect((await download).suggestedFilename()).toMatch(/^trial-balance-/);
  await expectAccessible(page, "trial balance");
  await narrowAndZoomed(page);

  // General ledger for checking: running balance.
  await page.goto("/accounting/books/ledger");
  await expect(page.getByRole("heading", { level: 1, name: "General ledger" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Opening balances/ })).toContainText("$2,500.00");
  await expect(page.getByRole("row", { name: /Float for the drawer/ })).toContainText("$2,400.00");
  await expectAccessible(page, "general ledger");
  await narrowAndZoomed(page);

  // Journal: the typed entry is marked and can be undone.
  await page.goto("/accounting/books/journal");
  await expect(page.getByRole("heading", { level: 1, name: "Journal" })).toBeVisible();
  await expect(page.getByText("Float for the drawer")).toBeVisible();
  await page.getByRole("button", { name: /Undo Typed entry on .*\$100\.00/ }).click();
  await expectAccessible(page, "journal, confirming an undo");
  await page.getByRole("button", { name: "Yes, undo it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Undone: the entry on" })).toBeVisible();
  await expect(page.getByText("Undo of an entry").first()).toBeVisible();
  await narrowAndZoomed(page);

  // Settings (owner): close the books through yesterday... or the start of the year.
  await page.goto("/accounting/books/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Books settings" })).toBeVisible();
  await page.getByLabel("Business type").selectOption({ label: "Single-member LLC" });
  await expect(page.getByLabel("Business type")).toHaveValue("single_llc");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "can't change once the books have entries" })).toBeVisible();
  await page.getByLabel("Business type").selectOption({ label: "Sole owner" });
  await page.getByLabel("Close the books through (optional)").fill(yearStart);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Nothing dated on or before" })).toBeVisible();
  await expectAccessible(page, "books settings");
  await narrowAndZoomed(page);
});

test("opening balances replace what the app had, are changed by saving again, and a card machine deposit is sorted with its fee", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const start = plusDays(today, -3);
  const before = plusDays(today, -6);
  // Before the books start, the app had $250 in checking.
  await page.goto("/accounting/books/new-entry");
  await page.getByLabel("Date", { exact: true }).fill(before);
  await page.getByRole("group", { name: "Line 1" }).getByLabel("Account").selectOption({ label: "1000 Checking" });
  await page.getByRole("group", { name: "Line 1" }).getByLabel("Debit").fill("250");
  await page.getByRole("group", { name: "Line 2" }).getByLabel("Account").selectOption({ label: "4800 Other sales" });
  await page.getByRole("group", { name: "Line 2" }).getByLabel("Credit").fill("250");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved: $250.00" })).toBeVisible();

  // Checking is asked for by name, with what the app had; empty isn't zero.
  await page.goto("/accounting/books/opening");
  await expect(page.getByRole("group", { name: "Balance 1" }).getByLabel("Account")).toHaveValue(/.+/);
  await page.getByLabel("Books start on").fill(start);
  await expect(page.getByText("The app has $250.00 from before this date; your amount replaces it.")).toBeVisible();
  await page.getByRole("button", { name: "Save opening balances" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "0 if there was nothing" })).toBeVisible();
  await expectAccessible(page, "opening balances with money from before");
  await narrowAndZoomed(page);
  for (const amount of ["5100", "5000"]) {
    await page.getByLabel("Amount in dollars").fill(amount);
    await page.getByRole("button", { name: "Save opening balances" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Opening balances saved" })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Amount in dollars")).toHaveValue(`${amount}.00`);
  }
  // Left out: it says what stays.
  await page.getByRole("group", { name: "Balance 1" }).getByLabel("Account").selectOption({ label: "1010 Savings" });
  await expect(page.getByText(/The app also has money from before this date in 1000 Checking \(\$250\.00\)/)).toBeVisible();
  await expectAccessible(page, "opening balances, an account left out");
  await page.goto("/accounting/books/trial-balance");
  await expect(page.getByRole("row", { name: /1000 Checking/ })).toContainText("$5,000.00");

  // A card machine that isn't Stripe pays $97.25 for $100 of sales.
  const [y, m, d] = today.split("-");
  await page.goto("/accounting/books/bank");
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue(/.+/);
  await page.getByLabel("Statement file").setInputFiles({ name: "fake.csv", mimeType: "text/csv", buffer: Buffer.from(`Date,Description,Amount\n${m}/${d}/${y},FAKE CARD CO,97.25`) });
  await page.getByRole("button", { name: "Bring in 1 line to Checking" }).click();
  await page.getByRole("button", { name: "Sort FAKE CARD CO, Money in $97.25" }).click();
  const form = page.getByRole("form", { name: "Sort FAKE CARD CO" });
  await form.getByRole("radio", { name: /^Card machine deposit/ }).check();
  await form.getByLabel("Card fees taken out (optional)").fill("2.75");
  await expectAccessible(page, "sorting a card machine deposit");
  await narrowAndZoomed(page);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "FAKE CARD CO: saved as a card machine deposit with $2.75 in fees." })).toBeVisible();
  await page.getByRole("button", { name: "All lines" }).click();
  await expect(page.getByText(/Card machine deposit/).first()).toBeVisible();
});

test("sales also in QuickBooks are left out of the books, never ones with a gift certificate, and put back", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const id = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const sale = async (line: object, cents: number) => {
    const r = await page.request.post(`/api/businesses/${id}/sales`, { headers: { "x-sas-request": "1" }, data: { lines: [{ unitCents: cents, quantity: 1, taxable: false, ...line }], payments: [{ method: "cash", amountCents: cents }] } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await sale({ kind: "custom", name: "Fake massage" }, 9000);
  await sale({ kind: "gift", name: "Gift certificate", gift: { recipientName: "Fake Friend", fromName: "Fake Sender", design: "classic", deliver: "print" } }, 5000);

  await page.goto("/accounting/books/left-out");
  await page.getByLabel("First day").fill(today);
  await page.getByLabel("Last day").fill(today);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.getByRole("region", { name: "Individual sales (1)" })).toContainText("$90.00");
  await expect(page.getByRole("region", { name: "Sales staying in your books (1)" })).toContainText("Sold or used a gift certificate");
  await page.getByRole("button", { name: "Leave out 1 sale" }).click();
  await expect(page.getByText(/^Leave out 1 sale, \$90\.00, from /)).toBeVisible();
  await expectAccessible(page, "leaving out sales");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Yes, leave them out" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 sale left out of your books and reports here." })).toBeVisible();
  const out = page.getByRole("region", { name: "Sales left out (1)" });
  await out.getByRole("link").click();
  await expect(page.getByText("This sale is in your other books")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Refund/ })).toHaveCount(0);
  await expectAccessible(page, "receipt of a sale left out");
  await page.goto("/sales");
  await expect(page.getByText("In your other books, not in these totals")).toBeVisible();
  await expect(page.getByRole("region", { name: "End of day" })).toContainText("1 sale.");

  await page.goto("/accounting/books/left-out");
  await page.getByLabel("First day").fill(today);
  await page.getByLabel("Last day").fill(today);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await out.getByRole("button", { name: "Put back 1 sale" }).click();
  await page.getByRole("button", { name: "Yes, put them back" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 sale put back in your books and reports." })).toBeVisible();
});

test("a whole year's expenses also in QuickBooks are left out and put back", async ({ page }) => {
  await massagePractice(page);
  const id = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const r = await page.request.post(`/api/businesses/${id}/expenses`, { headers: { "x-sas-request": "1" }, data: { date: today, category: "supplies", amountCents: 4500, method: "bank", vendor: "Fake Oils" } });
  expect(r.ok(), await r.text()).toBe(true);
  await page.goto("/accounting/books/left-out");
  await page.getByRole("button", { name: `Use all of ${today.slice(0, 4)}` }).click();
  await expect(page.getByLabel("First day")).toHaveValue(`${today.slice(0, 4)}-01-01`);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.getByRole("region", { name: "Expenses (1)" })).toContainText("Fake Oils");
  await page.getByRole("button", { name: "Leave out 1 expense" }).click();
  await expectAccessible(page, "leaving out expenses");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Yes, leave them out" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 expense left out of your books and reports here." })).toBeVisible();
  await page.goto("/accounting/expenses");
  await expect(page.getByText("In your other books, not in the total")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Change \$45\.00/ })).toHaveCount(0);
  await expectAccessible(page, "expenses with one left out");
  await page.goto("/accounting/books/left-out");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("button", { name: "Put back 1 expense" }).click();
  await page.getByRole("button", { name: "Yes, put them back" }).click();
  await expect(page.getByRole("region", { name: "Expenses (1)" })).toBeVisible();
});
