import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, wholeNote } from "./helpers";

/** Insurance typed once on the intake form, checked in one tap, then on the claim by itself (owner, 2026-12-22). Fake data only. */

async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-${name.replace(/\W+/g, "-")}.png`, fullPage: true });
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("insurance from the intake form to a claim: typed once, one tap, signed note", async ({ page }) => {
  test.setTimeout(240_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const biz = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${biz}`;
  const post = async (url: string, data: object) => {
    const r = await page.request.post(`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  await page.goto("/modules");
  await page.getByRole("checkbox", { name: /^Insurance billing/ }).check();
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /saved/i })).toBeVisible();
  await post("/insurance/codes", { code: "zz001", modifiers: [], label: "Fake service", chargeCents: 5000, units: 1, serviceId: null });
  const clientId = (await post("/clients", { name: "Jamie Fakeperson" })).id as string;

  // The permission wording is with the other form settings.
  await page.goto("/intake-settings");
  await expect(page.getByLabel("Permission to bill insurance")).toHaveValue(/pay this business directly/);
  await check(page, "intake settings with insurance");

  // The client's form.
  const { token } = await post(`/clients/${clientId}/intake/requests`, { kinds: ["insurance"], mode: "link" });
  const c = await page.context().newPage();
  await c.goto(`/intake#${token}`);
  await expect(c.getByRole("heading", { name: "Insurance", exact: true })).toBeVisible();
  await c.getByLabel("Your full name").fill("Jamie Fakeperson");
  await c.getByRole("button", { name: "Sign and send" }).click();
  await expect(c.getByRole("alert")).toContainText("Say if you want us to bill your insurance.");
  await c.getByRole("radio", { name: "Yes", exact: true }).check();
  await c.getByRole("button", { name: "Sign and send" }).click();
  await expect(c.getByRole("alert")).toContainText("Enter the member ID on the card");
  await check(c, "insurance form with problems");
  const you = c.getByRole("group", { name: "About you, as your insurance has it" });
  await you.getByLabel("First name").fill("Jamie");
  await you.getByLabel("Last name").fill("Fakeperson");
  await you.getByLabel("Your date of birth").fill("1990-02-03");
  await you.getByRole("radio", { name: "F", exact: true }).check();
  await you.getByLabel("Street address").fill("1 Main St");
  await you.getByLabel("City").fill("Manhattan");
  await you.getByLabel("State (2 letters)").fill("ks");
  await you.getByLabel("ZIP code").fill("66502");
  await c.getByRole("radio", { name: "Yes, a car accident" }).check();
  await c.getByLabel("Date of the accident").fill("2026-11-02");
  await c.getByLabel("State where it happened (2 letters)").fill("KS");
  const plan = c.getByRole("group", { name: "Your insurance", exact: true });
  await plan.getByLabel("Insurance company").fill("Fake Health Plan");
  await plan.getByLabel("Member ID").fill("FAKE123");
  await plan.getByRole("radio", { name: "My spouse" }).check();
  await expect(plan.getByRole("group", { name: "The person whose insurance it is" })).toBeVisible();
  await plan.getByRole("radio", { name: "Me", exact: true }).check();
  await plan.getByLabel("Photo of the front of the card (optional)").setInputFiles({ name: "card.png", mimeType: "image/png", buffer: PNG });
  await expect(plan.getByRole("img", { name: /front of the card/ })).toBeVisible();
  await c.getByRole("button", { name: "I have a second insurance" }).click();
  await expect(c.getByRole("group", { name: "Your second insurance" })).toBeVisible();
  await c.getByRole("button", { name: "Take off the second insurance" }).click();
  await c.getByRole("checkbox", { name: "I agree. Bill my insurance." }).check();
  await check(c, "insurance form filled in");
  await c.getByRole("button", { name: "Sign and send" }).click();
  await expect(c.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeFocused();

  // One tap at the desk.
  await page.goto(`/clients/${clientId}`);
  const box = page.getByRole("region", { name: "Insurance to check" });
  await expect(box).toContainText("Member ID FAKE123");
  await expect(box.getByRole("img", { name: /^Front of the insurance card/ })).toBeVisible();
  if (process.env.SCREENSHOT_DIR) await box.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-box.png` });
  await check(page, "insurance to check");
  await box.getByRole("button", { name: "It matches: use it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Insurance details saved." })).toBeVisible();
  await expect(box).toHaveCount(0);

  // The provider picks codes in the note; signing makes the claim.
  const note = (await post("/notes", { clientId })).id as string;
  await page.goto(`/notes/${note}`);
  await wholeNote(page);
  await page.getByLabel("Objective").fill("Tight low back.");
  const bill = page.getByRole("group", { name: "For the insurance claim (optional)" });
  await expect(bill).toContainText("Signing this note makes a draft claim");
  await bill.getByLabel("Diagnosis codes (ICD-10)").fill("back pain");
  await bill.getByRole("button", { name: "Add diagnosis" }).click();
  await expect(bill.getByText(/doesn't look like an ICD-10 code/)).toBeVisible();
  await bill.getByLabel("Diagnosis codes (ICD-10)").fill("m5450");
  await bill.getByLabel("Diagnosis codes (ICD-10)").press("Enter");
  await expect(bill.getByRole("list", { name: "Diagnoses picked" })).toContainText("M54.50");
  await bill.getByRole("checkbox", { name: "ZZ001, Fake service" }).check();
  if (process.env.SCREENSHOT_DIR) await bill.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-bill.png` });
  await check(page, "note with insurance claim");
  await page.getByRole("button", { name: "Sign and lock" }).click();
  await page.getByRole("button", { name: "Yes, sign it" }).click();
  await expect(page.getByText("A draft claim was made from this note")).toBeVisible();
  await expect(page.getByRole("article", { name: "Note" })).toContainText("M54.50");
  await check(page, "signed note with its claim");
  await page.getByRole("link", { name: "check claim 1001" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Claim 1001 for Jamie Fakeperson/ })).toBeVisible();
  await expect(page.getByLabel("ICD-10 codes")).toHaveValue("M54.50");
  await expect(page.getByRole("checkbox", { name: /^The client signed/ })).toBeChecked();
  const problems = page.getByRole("region", { name: "Checked for you" });
  await expect(problems).toContainText("Add the insurance company's claims address.");
  await expect(problems).not.toContainText("the client's");

  // Next time: filled in after the date of birth, nothing typed again.
  const next = await post(`/clients/${clientId}/intake/requests`, { kinds: ["insurance"], mode: "link" });
  await c.goto("about:blank");
  await c.goto(`/intake#${next.token}`);
  await c.getByRole("radio", { name: "Yes", exact: true }).check();
  await c.getByLabel("Date of birth, to fill it in").fill("1990-02-04");
  await c.getByRole("button", { name: "Fill in what you have" }).click();
  await expect(c.getByText("That date doesn't match what we have.")).toBeVisible();
  await check(c, "insurance form for a returning client");
  await c.getByLabel("Date of birth, to fill it in").fill("1990-02-03");
  await c.getByRole("button", { name: "Fill in what you have" }).click();
  await expect(c.getByLabel("Member ID")).toHaveValue("FAKE123");
  await expect(c.getByLabel("Street address")).toHaveValue("1 Main St");
  await c.close();

  // The signed form, on the client's page.
  await page.goto(`/clients/${clientId}`);
  await page.getByRole("link", { name: /^Insurance · / }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Insurance" })).toBeVisible();
  await expect(page.getByText("Permission agreed to")).toBeVisible();
  await check(page, "signed insurance form");
});
