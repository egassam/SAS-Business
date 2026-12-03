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
