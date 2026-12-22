import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(overflow, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}
const more = (page: Page) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
const status = (page: Page, text: string) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();

// Fake people, fake insurers, a made-up procedure code.
test("insurance billing: from a visit to a printed claim, a denial, the payment and the second insurance", async ({ page }) => {
  test.setTimeout(240_000);
  await massagePractice(page);
  const day = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
  await bookAppointment(page, { client: "Jamie Fakeperson", newClient: true, date: day, time: "10:00" });
  await expect(page.getByRole("heading", { level: 1, name: "Schedule" })).toBeVisible();

  // Off to begin with; turned on in Modules.
  await more(page);
  await expect(page.getByRole("link", { name: /^Statements for insurance/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Insurance billing/ })).toHaveCount(0);
  await page.goto("/modules");
  await page.getByRole("checkbox", { name: /^Insurance billing/ }).check();
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /saved/i })).toBeVisible();

  await page.goto("/statement-settings");
  await page.getByLabel("Tax ID (EIN)").fill("12-3456789");
  await page.getByLabel("Business address").fill("2 Oak Ave\nManhattan, KS 66502");
  await page.getByLabel("NPI for Casey Therapist (optional)").fill("1234567893");
  await page.getByRole("button", { name: "Save" }).click();
  await status(page, "Saved.");

  await more(page);
  await page.getByRole("link", { name: /^Insurance billing/ }).click();
  for (const name of ["Fake Health Plan", "Other Fake Plan"]) {
    await page.getByRole("button", { name: "Add an insurance company" }).click();
    const f = page.getByRole("form", { name: "Add an insurance company" });
    if (name === "Fake Health Plan") {
      await f.getByRole("button", { name: "Save company" }).click();
      await expect(f.getByRole("alert")).toContainText("Add the insurance company's name.");
      await check(page, "add an insurance company");
    }
    await f.getByLabel("Name", { exact: true }).fill(name);
    await f.getByLabel("Claims address").fill("PO Box 1");
    await f.getByLabel("City").fill("Topeka");
    await f.getByLabel("State (2 letters)").fill("KS");
    await f.getByLabel("ZIP").fill("66601");
    await f.getByRole("button", { name: "Save company" }).click();
    await status(page, `${name} saved.`);
  }
  await page.getByRole("button", { name: "Add a code" }).click();
  const code = page.getByRole("form", { name: "Add a code" });
  await code.getByLabel("Code", { exact: true }).fill("zz001");
  await code.getByLabel("Charge for all the units ($)").fill("100");
  await code.getByLabel("Units", { exact: true }).fill("4");
  await code.getByRole("button", { name: "Save code" }).click();
  await status(page, "ZZ001 saved.");
  await check(page, "insurance billing");

  // The client's coverage and details.
  await page.goto("/clients");
  await page.getByRole("link", { name: /Jamie Fakeperson/ }).first().click();
  await page.getByRole("link", { name: "Insurance and claims" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Insurance for Jamie Fakeperson" })).toBeVisible();
  for (const [button, company, id] of [["Add their insurance", "Fake Health Plan", "FAKE1"], ["Add their second insurance", "Other Fake Plan", "FAKE2"]] as const) {
    await page.getByRole("button", { name: button }).click();
    const f = page.getByRole("form", { name: "Add insurance" });
    await f.getByLabel("Insurance company").selectOption({ label: company });
    await f.getByLabel("Member ID").fill(id);
    await f.getByRole("button", { name: "Save insurance" }).click();
    await expect(page.getByText(`Member ID ${id}`)).toBeVisible();
  }
  await page.getByRole("checkbox", { name: /a claim has this day/ }).waitFor({ state: "detached" });
  await page.getByRole("group", { name: "Visits to bill" }).getByRole("checkbox").first().check();
  await check(page, "a client's insurance");
  await page.getByRole("button", { name: "Start the claim" }).click();

  // What's missing is listed; fixing it lets it print.
  await expect(page.getByRole("heading", { level: 1, name: /^Claim 1001 for Jamie Fakeperson/ })).toBeVisible();
  const problems = page.getByRole("region", { name: "Checked for you" });
  await expect(problems).toContainText("Add the client's date of birth.");
  await expect(problems).toContainText("Add at least one diagnosis code.");
  await expect(page.getByRole("button", { name: "I sent it: mark as sent" })).toHaveCount(0);
  await page.getByLabel("ICD-10 codes").fill("m5450");
  const line = page.getByRole("group", { name: "Service 1" });
  await expect(line.getByLabel("Date")).toHaveValue(day);
  await line.getByLabel("Use one of your codes").selectOption({ index: 1 });
  await expect(line.getByLabel("Charge ($)")).toHaveValue("100.00");
  await line.getByRole("checkbox", { name: "A: M54.50" }).check();
  await page.getByRole("checkbox", { name: /^The client signed/ }).check();
  await page.getByRole("button", { name: "Save and check the claim" }).click();
  await status(page, "Claim saved.");
  await expect(problems).not.toContainText("diagnosis code");
  await check(page, "a claim being made");
  await problems.getByRole("link", { name: "Client's insurance" }).first().click();
  await page.getByLabel("Date of birth").fill("1990-02-03");
  await page.getByLabel("Sex on the insurance").selectOption("F");
  await page.getByLabel("Street address").fill("1 Main St");
  await page.getByLabel("City").fill("Manhattan");
  await page.getByLabel("State (2 letters)").fill("KS");
  await page.getByLabel("ZIP").fill("66502");
  await page.getByRole("button", { name: "Save details" }).click();
  await status(page, "Client details for claims saved.");
  await page.getByRole("link", { name: /^Claim 1001/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Print on the CMS-1500 form" }).click();
  expect((await download).suggestedFilename()).toBe("claim-1001.pdf");
  await page.getByRole("button", { name: "I sent it: mark as sent" }).click();
  await status(page, "Marked as sent.");

  // Denied: it's in the follow-up list, and can be corrected and sent again.
  const answer = page.getByRole("form", { name: "Add an answer" });
  await answer.getByRole("checkbox", { name: "Denied" }).check();
  await answer.getByLabel("Why").fill("Fake reason");
  await answer.getByRole("button", { name: "Save answer" }).click();
  await status(page, "Answer saved.");
  await check(page, "a denied claim");
  await page.goto("/insurance");
  await page.getByRole("region", { name: "To follow up" }).getByRole("link", { name: /Jamie Fakeperson, claim 1001/ }).click();
  await page.getByRole("button", { name: "Correct it and send again" }).click();
  await page.getByRole("button", { name: "I sent it: mark as sent" }).click();
  await status(page, "Marked as sent.");

  await answer.getByLabel("They paid ($)").fill("60");
  await answer.getByLabel("Written off by contract ($)").fill("25");
  await answer.getByLabel("The client's part ($)").fill("15");
  await answer.getByRole("button", { name: "Save answer" }).click();
  await status(page, "A claim for the second insurance is ready to check.");
  await page.getByRole("link", { name: "claim 1002" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Claim 1002/ })).toBeVisible();
  await expect(page.getByText("The first one paid $60.00.")).toBeVisible();
  await expect(problems).toContainText("Nothing has to be fixed.");
});
