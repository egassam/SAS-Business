import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, wholeNote } from "./helpers";

async function snap(page: Page, info: TestInfo, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png` });
}

test("writes, signs and adds to a SOAP note for a visit", async ({ page }, info) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: today, time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await page.getByRole("button", { name: "Write SOAP note" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "SOAP note" })).toBeVisible();
  await expect(page.getByText("Draft: not signed yet")).toBeVisible();
  await wholeNote(page);

  await page.getByLabel("Subjective").fill("Tight shoulders from desk work.");
  await page.getByLabel("Objective").fill("Trigger points in upper trapezius, left worse.");
  await page.getByLabel("Plan").fill("Rebook in 2 weeks.");
  await page.getByRole("checkbox", { name: "Left shoulder" }).check();
  await page.getByRole("checkbox", { name: "Upper back" }).check();
  await page.getByRole("radio", { name: "Firm" }).check();
  await page.getByRole("checkbox", { name: "Trigger point" }).check();
  await page.getByLabel("Before the session").selectOption("6");
  await page.getByLabel("After the session").selectOption("3");
  await expectAccessible(page, "soap note draft");
  await page.getByRole("checkbox", { name: "Left shoulder" }).scrollIntoViewIfNeeded();
  await snap(page, info, "13-soap-body-diagram");
  await page.getByRole("button", { name: "Save now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Draft saved." })).toBeVisible();

  await page.getByRole("button", { name: "Sign and lock" }).click();
  // The confirmation must be where the person can see and tap it (on a phone: not below the screen or under the menu bar).
  const yes = page.getByRole("button", { name: "Yes, sign it" });
  await expect(yes).toBeInViewport({ ratio: 1 });
  await expect(yes).toBeFocused();
  const box = (await yes.boundingBox())!;
  const topElement = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(topElement).toContain("Yes, sign it");
  await yes.click();
  await expect(page.getByText(/Note signed\. It can no longer be changed/)).toBeVisible();
  const view = page.getByRole("article", { name: "Note" });
  await expect(view).toContainText("Tight shoulders from desk work.");
  await expect(view).toContainText("Left shoulder, Upper back");
  await expect(view).toContainText("6 / 3");
  await expect(page.getByRole("textbox", { name: "Subjective" })).toHaveCount(0); // no longer editable
  await expectAccessible(page, "signed note");

  await page.getByLabel("Add an addendum").fill("Client called: shoulders much better.");
  await page.getByRole("button", { name: "Add addendum" }).click();
  await expect(view).toContainText("Client called: shoulders much better.");

  await page.getByRole("link", { name: /All notes for Jamie Rivera/ }).click();
  await expect(page.getByRole("link", { name: /Signed.*Tight shoulders/ })).toBeVisible();
  await expectAccessible(page, "client page");

  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page.getByRole("button", { name: /Jamie Rivera.*Note signed/ })).toBeVisible();
});
