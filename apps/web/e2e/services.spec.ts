import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

test("services: add a suggested service for the business, or make your own", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Services/ }).click();

  const pick = page.getByLabel("Choose a service");
  // Massage suggestions come first; the ones the practice already has can't be added twice.
  await expect(pick.locator("optgroup").first()).toHaveAttribute("label", "Massage therapy");
  await expect(pick.locator("option", { hasText: "60-minute massage (60 min) (already added)" })).toBeDisabled();
  // Only massage: nothing from other kinds of business until someone of that kind joins the team.
  await expect(pick.locator("optgroup")).toHaveCount(1);
  await expect(pick.locator("option", { hasText: "Chiropractic adjustment" })).toHaveCount(0);
  await expect(page.getByLabel("Who does it", { exact: true }).locator("option")).toHaveText(["Anyone on the team", "Massage therapist"]);

  // A suggestion fills in the name, length and who does it; the name can still be changed.
  await pick.selectOption({ label: "Hot stone massage (90 min)" });
  await expect(page.getByLabel("Service name")).toHaveValue("Hot stone massage");
  await expect(page.getByLabel("Length in minutes")).toHaveValue("90");
  await expect(page.getByLabel("Who does it", { exact: true })).toHaveValue("massage");
  await page.getByLabel("Price in dollars (optional)").fill("130");
  await expectAccessible(page, "services with a suggestion chosen");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Hot stone massage was added." })).toBeVisible();
  await expect(page.getByText("90 minutes · $130.00 · Massage therapy")).toBeVisible();
  await expect(pick.locator("option", { hasText: "Hot stone massage (90 min) (already added)" })).toBeDisabled();

  // Make my own: any name.
  await expect(pick).toHaveValue("custom");
  await page.getByLabel("Service name").fill("Signature ritual");
  await page.getByLabel("Length in minutes").fill("75");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signature ritual was added." })).toBeVisible();
  await expect(page.getByText("Signature ritual", { exact: true })).toBeVisible();

  // The same name twice is caught with a clear message.
  await page.getByLabel("Service name").fill("signature ritual");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "You already have a service called signature ritual" })).toBeVisible();
  await expectAccessible(page, "services");

  // Removing a service asks first; "Keep it" leaves it.
  await page.getByRole("button", { name: "Remove Signature ritual" }).click();
  const confirm = page.getByRole("group", { name: "Remove Signature ritual?" });
  await expect(confirm).toContainText("Visits already booked and past sales keep it.");
  await expect(confirm.getByRole("button", { name: "Keep it" })).toBeFocused();
  await expectAccessible(page, "services, removing one");
  await confirm.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByText("Signature ritual", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove Signature ritual" }).click();
  await page.getByRole("group", { name: "Remove Signature ritual?" }).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signature ritual was removed." })).toBeVisible();
  await expect(page.getByText("Signature ritual", { exact: true })).toHaveCount(0);
  // It can be added again later.
  await page.getByLabel("Service name").fill("Signature ritual");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signature ritual was added." })).toBeVisible();
});
