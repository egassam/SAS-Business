import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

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
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-${name.replace(/\W+/g, "-")}.png`, fullPage: true });
}

test("payroll: set up, add an employee and a contractor, run payroll, approve, and print a stub", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("dialog", (d) => d.accept());
  await massagePractice(page);
  // Payroll is off the menus until an expert looks it over (owner, 2026-12-08); its screens still work.
  await page.getByRole("link", { name: "More", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "More" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Payroll/ })).toHaveCount(0);
  await page.goto("/payroll");
  await expect(page.getByRole("heading", { level: 1, name: "Payroll" })).toBeVisible();

  // Business details first; the EIN is checked.
  await page.getByLabel("Legal business name").fill("Healing Hands LLC");
  await page.getByLabel("EIN", { exact: true }).fill("123");
  await page.getByLabel("Business address").fill("1 Main St, Austin, TX 78701");
  await check(page, "payroll setup");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("alert")).toContainText("9-digit EIN");
  await page.getByLabel("EIN", { exact: true }).fill("12-3456789");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payroll details saved." })).toBeVisible();
  await expect(page.getByText("EIN 12-3456789")).toBeVisible();

  // An employee in Texas, paid hourly.
  await page.getByRole("link", { name: "Add a person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Add someone you pay" })).toBeVisible();
  await page.getByLabel("Legal name").fill("Jordan Lee");
  await page.getByLabel("Social Security number", { exact: true }).fill("123-45-6789");
  await page.getByLabel("State they work in").selectOption("TX");
  await expect(page.getByLabel("State they work in")).toHaveAccessibleDescription(/No state income tax/);
  await page.getByLabel("Hourly rate ($)").fill("25");
  await check(page, "payroll add employee");
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Payroll" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Jordan Lee.*Employee · TX · \$25\.00\/hour/ })).toBeVisible();

  // A contractor paid per service: no W-4.
  await page.getByRole("link", { name: "Add a person" }).click();
  await page.getByRole("radio", { name: /Contractor/ }).check();
  await expect(page.getByRole("heading", { name: "Form W-4" })).toHaveCount(0);
  await page.getByLabel("Legal name").fill("Sam Ortiz");
  await page.getByLabel("Social Security number or EIN").fill("98-7654321");
  await page.getByLabel("State they work in").selectOption("CA");
  await page.getByLabel("Per service ($)").fill("45");
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("link", { name: /Sam Ortiz.*Contractor/ })).toBeVisible();

  // The Social Security number is never shown again in full.
  await page.getByRole("link", { name: /Jordan Lee/ }).click();
  await expect(page.getByLabel("Social Security number", { exact: true })).toHaveAccessibleDescription(/On file: •••-••-6789/);
  await expect(page.getByText("123-45-6789")).toHaveCount(0);
  await page.getByRole("link", { name: "← Payroll" }).click();

  // Texas unemployment from the rate notice.
  const tx = page.getByRole("form", { name: "Texas" });
  await tx.getByLabel("TX unemployment rate (%)").fill("2.7");
  await tx.getByLabel("TX taxable wage base ($)").fill("9000");
  await tx.getByRole("button", { name: "Save Texas" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Texas saved." })).toBeVisible();
  await check(page, "payroll home");

  // The federal tax tables are approved before the first run.
  const taxes = page.getByRole("region", { name: "Tax tables" });
  await expect(taxes).toContainText("Approve before your next pay run: Federal 2026.");
  await taxes.getByRole("link", { name: "Look over and approve" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Tax tables" })).toBeVisible();
  const federal = page.getByRole("region", { name: "Federal 2026" });
  await expect(federal).toContainText("Waiting for approval.");
  await expect(federal).toContainText("The app's answer matches all 5 to the cent.");
  await expect(federal).toContainText("Look at these more closely.");
  await expect(federal.getByRole("row", { name: /Single, every 2 weeks, \$2,000/ })).toContainText("$156.15 ✓ matches");
  await expect(federal.getByRole("link", { name: /Read the publication/ })).toHaveAttribute("href", "https://www.irs.gov/pub/irs-pdf/p15t.pdf");
  await expect(page.getByText(/Other tables in the app/)).toBeVisible();
  if (new Date().getMonth() >= 10) await expect(page.getByRole("status").filter({ hasText: /tables aren.t in the app yet: Federal/ })).toBeVisible();
  await check(page, "tax tables");
  if (process.env.SCREENSHOT_DIR) await federal.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-tax-table-card.png` });
  await federal.getByRole("button", { name: "Approve Federal 2026" }).click();
  await expect(page.getByRole("alert")).toContainText("Tick the box");
  await federal.getByRole("checkbox", { name: /I've looked over Federal 2026/ }).check();
  await federal.getByRole("button", { name: "Approve Federal 2026" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Federal 2026 approved." })).toBeVisible();
  await expect(federal).toContainText(/Approved .* by you\./);
  await expect(page.getByText("Everything your payroll needs is approved.")).toBeVisible();
  await check(page, "tax tables approved");
  await page.getByRole("link", { name: "← Payroll" }).click();
  await expect(page.getByRole("region", { name: "Tax tables" })).toContainText("are approved");

  // Run payroll.
  await page.getByLabel("Pay period starts").fill("2026-11-23");
  await page.getByLabel("Pay period ends").fill("2026-12-06");
  await page.getByLabel("Pay date").fill("2026-12-11");
  await page.getByRole("button", { name: "Start pay run" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Pay run for/ })).toBeVisible();
  await page.getByLabel("Jordan Lee: hours").fill("72");
  await page.getByRole("button", { name: "Update Jordan Lee's pay" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jordan Lee's pay updated." })).toBeVisible();
  const jordan = page.getByRole("region", { name: "Jordan Lee" });
  // 72 × $25 = $1,800 every 2 weeks, single: (46,800 − 8,600 − 19,900) × 12% + 1,240 = 3,436 ÷ 26 = 132.15
  await expect(jordan.getByRole("row", { name: /Gross pay/ })).toContainText("$1,800.00");
  await expect(jordan.getByRole("row", { name: /Federal income tax/ })).toContainText("-$132.15");
  await expect(jordan.getByRole("row", { name: /Social Security/ })).toContainText("-$111.60");
  await expect(jordan.getByRole("row", { name: /Medicare/ })).toContainText("-$26.10");
  await page.getByLabel("Sam Ortiz: services done").fill("3");
  await page.getByRole("button", { name: "Update Sam Ortiz's pay" }).click();
  await expect(page.getByRole("region", { name: "Sam Ortiz" }).getByRole("row", { name: /Take-home pay/ })).toContainText("$135.00");
  await check(page, "pay run draft");

  await page.getByRole("button", { name: "Approve pay run" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Approved\. Wages/ })).toBeVisible();
  await expect(page.getByLabel("Jordan Lee: hours")).toHaveCount(0);

  await page.getByRole("link", { name: /Jordan Lee's pay stub/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Pay stub: Jordan Lee" })).toBeVisible();
  await expect(page.getByText("Healing Hands LLC")).toBeVisible();
  await expect(page.getByRole("row", { name: /Take-home pay/ })).toContainText(`$${(1800 - 132.15 - 111.6 - 26.1).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  await check(page, "pay stub");
});

test("payroll: state withholding forms, and state income tax on the paycheck", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.goto("/payroll");
  await page.getByLabel("Legal business name").fill("Healing Hands LLC");
  await page.getByLabel("EIN", { exact: true }).fill("12-3456789");
  await page.getByLabel("Business address").fill("1 Main St, Chicago, IL 60601");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payroll details saved." })).toBeVisible();

  await page.getByRole("link", { name: "Add a person" }).click();
  await page.getByLabel("Legal name").fill("Morgan Diaz");
  await page.getByLabel("Social Security number", { exact: true }).fill("123-45-6789");
  await page.getByLabel("Hourly rate ($)").fill("25");

  // Utah uses the federal W-4: no separate form.
  await page.getByLabel("State they work in").selectOption("UT");
  await expect(page.getByRole("heading", { name: "Utah withholding" })).toBeVisible();
  await expect(page.getByText(/There's no separate state form/)).toBeVisible();

  // Arizona: a percentage from Form A-4.
  await page.getByLabel("State they work in").selectOption("AZ");
  await page.getByRole("checkbox", { name: /They filled out Form A-4/ }).check();
  await expect(page.getByLabel("Percentage chosen on Form A-4")).toBeVisible();

  // New York: IT-2104, with New York City or Yonkers tax asked per person.
  await page.getByLabel("State they work in").selectOption("NY");
  const ny = page.getByRole("region", { name: "New York Form IT-2104" });
  await ny.getByRole("checkbox", { name: /They filled out Form IT-2104/ }).check();
  await ny.getByLabel("Filing status on Form IT-2104").selectOption("single");
  await expect(ny.getByRole("radio", { name: "None of these" })).toBeChecked();
  await ny.getByRole("radio", { name: "Lives in New York City" }).check();
  await expect(ny.getByLabel("New York City allowances (line 2)")).toBeVisible();
  await expect(ny.getByLabel(/Extra New York City or Yonkers withholding/)).toBeVisible();
  await check(page, "payroll new york form");

  // New Jersey: an optional rate table from line 3. Michigan: the city income tax question.
  await page.getByLabel("State they work in").selectOption("NJ");
  const nj = page.getByRole("region", { name: "New Jersey Form NJ-W4" });
  await nj.getByRole("checkbox", { name: /They filled out Form NJ-W4/ }).check();
  await expect(nj.getByLabel("Rate table chosen on line 3")).toHaveValue("");
  await nj.getByLabel("Rate table chosen on line 3").selectOption("C");
  await check(page, "payroll new jersey form");
  await page.getByLabel("State they work in").selectOption("MI");
  const mi = page.getByRole("region", { name: "Michigan Form MI-W4" });
  await expect(mi.getByRole("radio", { name: "No Michigan city income tax" })).toBeChecked();
  await expect(mi.getByRole("radio", { name: /Lives or works in a Michigan city with income tax/ })).toBeVisible();

  // Massachusetts: M-4 exemptions, head of household, blind.
  await page.getByLabel("State they work in").selectOption("MA");
  const ma = page.getByRole("region", { name: "Massachusetts Form M-4" });
  await ma.getByRole("checkbox", { name: /They filled out Form M-4/ }).check();
  await ma.getByLabel("Filing status on Form M-4").selectOption("head");
  await expect(ma.getByLabel("Total exemptions (line 4)")).toHaveAccessibleDescription(/spouse counts as 4/);
  await check(page, "payroll massachusetts form");

  // Illinois: IL-W-4 allowances.
  await page.getByLabel("State they work in").selectOption("IL");
  const il = page.getByRole("region", { name: "Illinois Form IL-W-4" });
  await expect(il.getByRole("checkbox", { name: /They filled out Form IL-W-4/ })).not.toBeChecked();
  await expect(il.getByText(/Without an IL-W-4, Illinois withholds on all wages/)).toBeVisible();
  await il.getByRole("checkbox", { name: /They filled out Form IL-W-4/ }).check();
  await il.getByLabel("Basic allowances (line 1)").fill("1");
  await check(page, "payroll state form");
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("link", { name: /Morgan Diaz.*Employee · IL/ })).toBeVisible();

  // Starting a run before approving says what to approve.
  await page.getByLabel("Pay period starts").fill("2026-11-23");
  await page.getByLabel("Pay period ends").fill("2026-12-06");
  await page.getByLabel("Pay date").fill("2026-12-11");
  await page.getByRole("button", { name: "Start pay run" }).click();
  await expect(page.getByRole("alert")).toContainText("Approve the tax tables first: Federal 2026, Illinois 2026.");
  await page.goto("/payroll/tax-tables");
  // From December 1, a state with no tables for next year can keep this year's, once they're approved.
  const now = new Date();
  const offered = (now.getFullYear() === 2026 && now.getMonth() === 11) || now.getFullYear() === 2027;
  const keep = page.getByRole("region", { name: "Illinois 2027: not in the app yet" });
  if (offered) await expect(keep).toContainText("Approve Illinois 2026 below first.");
  await expect(page.getByRole("region", { name: "Illinois 2026", exact: true })).not.toContainText("Look at these more closely.");
  for (const name of ["Federal 2026", "Illinois 2026"]) {
    const r = page.getByRole("region", { name, exact: true });
    await r.getByRole("checkbox", { name: new RegExp(`I've looked over ${name}`) }).check();
    await r.getByRole("button", { name: `Approve ${name}` }).click();
    await expect(page.getByRole("status").filter({ hasText: `${name} approved.` })).toBeVisible();
  }
  if (offered) {
    await keep.getByRole("button", { name: "Keep using Illinois 2026" }).click();
    await expect(page.getByRole("alert")).toContainText("Tick the box");
    await keep.getByRole("checkbox", { name: /Illinois hasn't published 2027 tables/ }).check();
    await check(page, "tax tables keep");
    await keep.getByRole("button", { name: "Keep using Illinois 2026" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Illinois 2026 will be used for 2027 pay dates." })).toBeVisible();
    await expect(keep).toContainText(/Using Illinois 2026 for 2027 pay dates, chosen .* by you\./);
  }
  await page.goto("/payroll");

  await page.getByLabel("Pay period starts").fill("2026-11-23");
  await page.getByLabel("Pay period ends").fill("2026-12-06");
  await page.getByLabel("Pay date").fill("2026-12-11");
  await page.getByRole("button", { name: "Start pay run" }).click();
  await page.getByLabel("Morgan Diaz: hours").fill("72");
  await page.getByRole("button", { name: "Update Morgan Diaz's pay" }).click();
  // $1,800 every 2 weeks, 1 basic allowance: (1,800 − 2,925 ÷ 26) × 4.95% = $83.53
  await expect(page.getByRole("region", { name: "Morgan Diaz" }).getByRole("row", { name: /State income tax/ })).toContainText("-$83.53");

  // The form is kept with the person.
  await page.goto("/payroll");
  await page.getByRole("link", { name: /Morgan Diaz/ }).click();
  await expect(page.getByLabel("Basic allowances (line 1)")).toHaveValue("1");
});

test("payroll: Indiana asks for the county and the WH-4's dependent lines", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/payroll");
  await page.getByLabel("Legal business name").fill("Healing Hands LLC");
  await page.getByLabel("EIN", { exact: true }).fill("12-3456789");
  await page.getByLabel("Business address").fill("1 Main St, Indianapolis, IN 46204");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payroll details saved." })).toBeVisible();

  await page.getByRole("link", { name: "Add a person" }).click();
  await page.getByLabel("Legal name").fill("Riley Park");
  await page.getByLabel("Social Security number", { exact: true }).fill("123-45-6789");
  await page.getByLabel("Hourly rate ($)").fill("20");
  await page.getByLabel("State they work in").selectOption("IN");
  const wh4 = page.getByRole("region", { name: "Indiana Form WH-4" });
  const county = wh4.getByLabel(/Indiana county on January 1/);
  await expect(county).toHaveValue("");
  // The county is needed even without a WH-4.
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose their Indiana county on January 1.");
  await county.selectOption("49");
  await wh4.getByRole("checkbox", { name: /They filled out Form WH-4/ }).check();
  await wh4.getByLabel("Exemptions (line 5)").fill("2");
  await wh4.getByLabel("Adopted dependent exemptions (line 8)").fill("1");
  await expect(wh4.getByLabel(/Extra county withholding \(line 10\)/)).toBeVisible();
  await check(page, "payroll indiana form");
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("link", { name: /Riley Park.*Employee · IN/ })).toBeVisible();
  await page.getByRole("link", { name: /Riley Park/ }).click();
  await expect(page.getByLabel(/Indiana county on January 1/)).toHaveValue("49");
  await expect(page.getByLabel("Adopted dependent exemptions (line 8)")).toHaveValue("1");
});

test("payroll: a sole owner (DBA) uses their Social Security number to pay contractors", async ({ page }) => {
  test.setTimeout(60_000);
  await massagePractice(page);
  await page.goto("/payroll");
  await page.getByRole("radio", { name: /My Social Security number/ }).check();
  await expect(page.getByLabel("Legal business name")).toHaveAccessibleDescription(/DBA/);
  await page.getByLabel("Legal business name").fill("Pat Example DBA Healing Hands");
  await page.getByLabel("Your Social Security number").fill("12-3456789");
  await page.getByLabel("Business address").fill("1 Main St, Austin, TX 78701");
  await check(page, "payroll setup ssn");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("alert")).toContainText("That looks like an EIN");
  await page.getByLabel("Your Social Security number").fill("345-67-8901");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payroll details saved." })).toBeVisible();
  await expect(page.getByText("Owner's Social Security number •••-••-8901")).toBeVisible();
  await expect(page.getByText("345-67-8901")).toHaveCount(0);
  await expect(page.getByText(/Fine for paying contractors/)).toBeVisible();
  await check(page, "payroll ssn saved");

  // Changing details keeps the number on file without showing it.
  await page.getByRole("button", { name: "Change business details" }).click();
  await expect(page.getByLabel("Your Social Security number")).toHaveValue("");
  await expect(page.getByLabel("Your Social Security number")).toHaveAccessibleDescription(/On file: •••-••-8901\. Leave empty to keep it\./);
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByText("Owner's Social Security number •••-••-8901")).toBeVisible();
});

test("payroll: your own rates make a state the app doesn't calculate payable, with a city tax picked per person", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.goto("/payroll");
  await page.getByLabel("Legal business name").fill("Healing Hands LLC");
  await page.getByLabel("EIN", { exact: true }).fill("12-3456789");
  await page.getByLabel("Business address").fill("1 Main St, Philadelphia, PA 19107");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Payroll details saved." })).toBeVisible();

  // Pennsylvania isn't calculated by the app: the person page says what to do.
  await page.getByRole("link", { name: "Add a person" }).click();
  await page.getByLabel("Legal name").fill("Casey Fox");
  await page.getByLabel("Social Security number", { exact: true }).fill("123-45-6789");
  await page.getByLabel("Hourly rate ($)").fill("20");
  await page.getByLabel("State they work in").selectOption("PA");
  await expect(page.getByLabel("State they work in")).toHaveAccessibleDescription(/enter your own Pennsylvania income tax rate/i);
  await page.getByRole("button", { name: "Add to payroll" }).click();
  await expect(page.getByRole("link", { name: /Casey Fox.*Pennsylvania needs your own rate/ })).toBeVisible();

  // Rates are entered on the Tax tables page.
  await page.goto("/payroll/tax-tables");
  const rates = page.getByRole("region", { name: "Your own rates" });
  await expect(rates.getByText(/doesn't calculate Pennsylvania yet/)).toBeVisible();
  await rates.getByRole("button", { name: "Add a rate" }).click();
  const form = rates.getByRole("form", { name: "Add a rate" });
  await expect(form.getByLabel("State", { exact: true })).toHaveValue("PA");
  await form.getByLabel("Rate (%)").fill("30");
  await check(page, "payroll own rate form");
  await form.getByRole("button", { name: "Add rate" }).click();
  await expect(form.getByRole("alert")).toContainText("0 to 20");
  await form.getByLabel("Rate (%)").fill("3.07");
  await form.getByRole("button", { name: "Add rate" }).click();
  await expect(rates.getByRole("status").filter({ hasText: "Pennsylvania income tax added: 3.07%." })).toBeVisible();

  await rates.getByRole("button", { name: "Add a rate" }).click();
  await form.getByRole("radio", { name: /Another tax, like a city's/ }).check();
  await form.getByLabel("What it's called").fill("Philadelphia wage tax");
  await form.getByLabel("Rate (%)").fill("3.74");
  await form.getByRole("button", { name: "Add rate" }).click();
  await expect(rates.getByRole("status").filter({ hasText: "Philadelphia wage tax added: 3.74%." })).toBeVisible();
  await expect(rates.getByText(/3\.74% · only people you pick/)).toBeVisible();
  await check(page, "payroll own rates");

  // Removing asks first.
  await rates.getByRole("button", { name: "Remove Philadelphia wage tax" }).click();
  await rates.getByRole("button", { name: "Keep it" }).click();
  await expect(rates.getByRole("button", { name: "Remove Philadelphia wage tax" })).toBeVisible();

  // No sideways scrolling at 320px wide, or with 200% text.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);

  // On the person: their extra amount and the city tax.
  await page.goto("/payroll");
  await page.getByRole("link", { name: /Casey Fox/ }).click();
  await expect(page.getByLabel("State they work in")).toHaveAccessibleDescription(/Your own Pennsylvania income tax rate \(3\.07%\)/);
  const own = page.getByRole("region", { name: "Pennsylvania withholding" });
  await own.getByLabel("Extra Pennsylvania withholding ($ per paycheck)").fill("5");
  await page.getByRole("region", { name: "Your other Pennsylvania rates" }).getByRole("checkbox", { name: /Philadelphia wage tax/ }).check();
  await check(page, "payroll person own rates");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Philadelphia wage tax/ })).toBeChecked();
  await expect(page.getByLabel("Extra Pennsylvania withholding ($ per paycheck)")).toHaveValue("5.00");
});

test("payroll shows in More only in the owner's own (never billed) business", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/more");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Payroll/ })).toHaveCount(0);
  // The same business as if it were the owner's own: the business details say "never billed".
  await page.route(/\/api\/businesses\/[0-9a-f-]+$/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, plan: { ...body.plan, status: "comped", readOnly: false, daysLeft: null, reason: null } } });
  });
  await page.reload();
  await expect(page.getByRole("link", { name: /^Payroll/ })).toBeVisible();
  await expectAccessible(page, "More with payroll");
});
