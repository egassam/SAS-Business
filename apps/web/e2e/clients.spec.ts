import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("clients: the list first, and Add a client opens a short form for one or several", async ({ page }) => {
  await massagePractice(page);
  await page.goto("/clients");
  await expect(page.getByRole("heading", { level: 1, name: "Clients" })).toBeVisible();
  // The form is closed until it's wanted.
  await expect(page.getByLabel("Name")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "0 clients" })).toBeVisible();
  await expectAccessible(page, "clients list");
  await noHorizontalScroll(page);

  await page.getByRole("button", { name: "Add a client" }).click();
  await expect(page.getByLabel("Name")).toBeFocused();
  // A name is needed; the error is tied to the field.
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByLabel("Name")).toHaveAccessibleDescription(/Enter a name/);
  await expectAccessible(page, "add a client, with an error");
  await noHorizontalScroll(page);

  // Two in a row: the form stays open and the cursor goes back to Name.
  await page.getByLabel("Name").fill("Jamie Rivera");
  await page.getByLabel("Phone (optional)").fill("555-010-0101");
  await page.getByLabel("Email (optional)").fill("jamie@example.com");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was added." })).toBeVisible();
  await expect(page.getByLabel("Name")).toBeFocused();
  await page.getByLabel("Name").fill("Sam Lee");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sam Lee was added." })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "2 clients" })).toBeVisible();

  // Done closes the form and puts focus back on the button.
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-clients-adding.png` });
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Add a client" })).toBeFocused();
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-clients-list.png` });

  // Search narrows the list.
  await page.getByLabel("Search clients").fill("jamie");
  await expect(page.getByRole("status").filter({ hasText: "1 of 2 shown" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Jamie Rivera/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Sam Lee/ })).toHaveCount(0);
  await expectAccessible(page, "clients, searched");
  await noHorizontalScroll(page);

  // The link in the message opens the new client's page.
  await page.getByLabel("Search clients").fill("");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Pat Morgan");
  await page.getByRole("button", { name: "Add client" }).click();
  await page.getByRole("link", { name: "Open their page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Pat Morgan" })).toBeVisible();
});

test("clients: add an email when booking a new client, and edit contact details on the client page", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  // A new client made while booking can have an email.
  await page.goto("/schedule/new");
  const add = page.getByRole("button", { name: "Add a new client" });
  if (await add.isVisible()) await add.click();
  await page.getByLabel("New client's name").fill("Riley Booked");
  await expect(page.getByLabel("Email (optional)")).toBeVisible();
  await expectAccessible(page, "new appointment, new client with email");
  await page.getByLabel("Email (optional)").fill("riley@example.com");
  await page.getByLabel("Date", { exact: true }).fill("2031-03-04");
  await page.getByLabel("Start time").fill("10:00");
  // Wait for the booking to save before leaving the page (going to Clients too soon raced it).
  const booked = page.waitForResponse((r) => r.request().method() === "POST" && /\/appointments$/.test(new URL(r.url()).pathname));
  await page.getByRole("button", { name: "Book appointment" }).click();
  expect((await booked).ok()).toBe(true);
  await page.goto("/clients");
  await expect(page.getByRole("link", { name: /Riley Booked/ })).toContainText("riley@example.com");

  // A client added without an email gets one later from their page.
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Jordan Noemail");
  await page.getByRole("button", { name: "Add client" }).click();
  await page.getByRole("link", { name: "Open their page" }).click();
  const contact = page.getByRole("region", { name: "Contact details" });
  await expect(contact).toContainText("None. Add one to email reminders and forms.");
  await expect(page.getByRole("checkbox", { name: /Email appointment reminders/ })).toHaveCount(0);
  await contact.getByRole("button", { name: "Add email or phone" }).click();
  await contact.getByLabel("Email (optional)").fill("not an email");
  await contact.getByRole("button", { name: "Save" }).click();
  await expect(contact.getByLabel("Email (optional)")).toHaveAccessibleDescription(/Enter an email address/);
  await expectAccessible(page, "client contact details, with an error");
  await noHorizontalScroll(page);
  await contact.getByLabel("Email (optional)").fill("jordan@example.com");
  await contact.getByLabel("Phone (optional)").fill("555-010-0199");
  await contact.getByRole("button", { name: "Save" }).click();
  await expect(contact.getByRole("status").filter({ hasText: "Contact details saved." })).toBeVisible();
  await expect(contact).toContainText("jordan@example.com");
  // With an email, reminders and specials can be turned on.
  await expect(page.getByRole("checkbox", { name: /Email appointment reminders/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Contact details" })).toContainText("555-010-0199");
  // An organization (a team or company) can be booked several times at once by staff (owner, 2026-12-17).
  const org = page.getByRole("checkbox", { name: /Organization: can be booked more than once at the same time/ });
  await expect(org).not.toBeChecked();
  await org.check();
  await expect(org).toBeChecked();
  await expectAccessible(page, "client page, organization switch");
  await noHorizontalScroll(page);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Organization: can be booked more than once/ })).toBeChecked();
});
