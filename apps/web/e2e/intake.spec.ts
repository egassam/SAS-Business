import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

const chicagoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

test("intake forms: link, front desk, signed forms, reminders and settings", async ({ page }) => {
  test.setTimeout(180_000);
  await massagePractice(page);
  const clientId = await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    const r = await fetch(`/api/businesses/${me.businesses[0].id}/clients`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sas-request": "1" },
      body: JSON.stringify({ name: "Jamie Rivera", phone: "555-010-0123", email: "jamie@example.com" }),
    });
    return (await r.json()).id as string;
  });

  // The schedule flags an upcoming visit until the forms are in.
  await bookAppointment(page, { client: "Jamie Rivera", date: plusDays(chicagoToday, 3), time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await page.goto(`/schedule?date=${plusDays(chicagoToday, 3)}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera.*Forms needed/ })).toBeVisible();

  // Client page: both forms needed.
  await page.goto(`/clients/${clientId}`);
  const section = page.getByRole("region", { name: "Intake forms" });
  await expect(section).toContainText("Health history: Needed");
  await expect(section).toContainText("Consent: Needed");
  await expectAccessible(page, "client intake section");

  // A private link for the client's phone.
  await section.getByRole("button", { name: "Get a link" }).click();
  const linkBox = section.getByLabel(/Link for the client/);
  await expect(linkBox).toHaveValue(/\/intake#[A-Za-z0-9_-]{40,}$/);
  const link = await linkBox.inputValue();
  await expect(section.getByRole("heading", { name: "Links not used yet" })).toBeVisible();

  const client = await page.context().newPage();
  await client.goto(link);
  await expect(client.getByRole("heading", { level: 1, name: "Your forms" })).toBeVisible();
  await expect(client.getByRole("heading", { name: "Health history" })).toBeVisible();
  await expect(client.getByRole("heading", { name: "Consent to treatment" })).toBeVisible();
  await expect(client.getByText("Jamie")).toHaveCount(0); // no client details on the page
  await expectAccessible(client, "intake page");
  if (process.env.SCREENSHOT_DIR) await client.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-intake-page.png`, fullPage: true });
  await noHorizontalScroll(client);

  // Sending it empty: a summary of what to fix, focused and announced, with links to each answer.
  await client.getByRole("button", { name: "Sign and send" }).click();
  const summary = client.getByRole("alert").filter({ hasText: "Please check these" });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole("link", { name: "Enter your date of birth." })).toBeVisible();
  await expect(summary.getByRole("link", { name: "Check the box to agree before signing." })).toBeVisible();
  await expect(client.getByLabel("Date of birth")).toHaveAttribute("aria-invalid", "true");
  await expectAccessible(client, "intake page with errors");
  await summary.getByRole("link", { name: "Enter your date of birth." }).click();
  await expect(client.getByLabel("Date of birth")).toBeFocused();

  // Fill it in and sign.
  await client.getByLabel("Date of birth").fill("1985-04-12");
  await client.getByLabel("Emergency contact's name").fill("Sam Rivera");
  await client.getByLabel("Emergency contact's phone").fill("555-010-0199");
  await client.getByRole("radio", { name: "Medium" }).check();
  await client.getByRole("group", { name: "Have you had a professional massage before?" }).getByRole("radio", { name: "Yes" }).check();
  await client.getByRole("checkbox", { name: "Blood clots or deep vein thrombosis (DVT)" }).check();
  await client.getByRole("checkbox", { name: "Pregnant" }).check();
  await client.getByLabel("Medicines you take (optional)").fill("Blood thinner");
  await client.getByRole("checkbox", { name: "I have read and agree to the above." }).check();
  await client.getByLabel("Your full name").fill("Jamie Rivera");
  await client.getByRole("button", { name: "Sign and send" }).click();
  await expect(client.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeFocused();
  expect(client.url()).not.toContain("#"); // the used link leaves the address bar
  await client.setViewportSize({ width: 320, height: 800 });
  await noHorizontalScroll(client);
  await client.close();

  // Staff see what to check before treatment, and the signed forms.
  await page.reload();
  await expect(section).toContainText(/Health history: signed/);
  const caution = section.locator(".alert-caution");
  await expect(caution).toContainText("Blood clots or deep vein thrombosis (DVT)");
  await expect(caution).toContainText("Pregnant");
  await expect(section.getByRole("heading", { name: "Links not used yet" })).toHaveCount(0);
  await section.getByRole("link", { name: /Health history ·/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Health history" })).toBeVisible();
  await expect(page.getByText("Blood thinner")).toBeVisible();
  await expect(page.getByText("Pregnant (check before treatment)")).toBeVisible();
  if (process.env.SCREENSHOT_DIR) {
    await page.goBack();
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-intake-client.png`, fullPage: true });
    await page.goForward();
  }
  await expectAccessible(page, "signed health history");
  await noHorizontalScroll(page);

  // The schedule no longer flags the visit.
  await page.goto(`/schedule?date=${plusDays(chicagoToday, 3)}&view=day`);
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).not.toContainText("Forms needed");

  // Front desk: the consent again, on this device, signed by a parent.
  await page.goto(`/clients/${clientId}`);
  await section.getByRole("checkbox", { name: "Health history" }).uncheck();
  await section.getByRole("button", { name: "Fill in now on this device" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your forms" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Health history" })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "I have read and agree to the above." }).check();
  await page.getByRole("radio", { name: /parent or guardian/ }).check();
  await page.getByLabel("Your full name").fill("Pat Rivera");
  await page.getByRole("button", { name: "Sign and send" }).click();
  await expect(page.getByText("Enter your relationship to the client (for example parent).").first()).toBeVisible();
  await page.getByLabel("Your relationship to the client").fill("Parent");
  await page.getByRole("button", { name: "Sign and send" }).click();
  await expect(page.getByText("Please hand the device back to the front desk.")).toBeVisible();
  await page.goto(`/clients/${clientId}`);
  await expect(section.getByRole("link", { name: /Consent to treatment ·/ })).toHaveCount(2);

  // Owner settings.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Intake forms/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Intake forms" })).toBeVisible();
  await expect(page.getByLabel("Consent wording")).toHaveValue(/not a substitute for medical care/);
  await page.getByLabel("Links work for (days)").fill("3");
  await page.getByRole("checkbox", { name: /Notice of Privacy Practices/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expectAccessible(page, "intake settings");
});
