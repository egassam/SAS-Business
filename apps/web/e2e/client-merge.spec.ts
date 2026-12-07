import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

test("merges a misspelled duplicate into the client's record", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);

  // The owner's record (misspelled, with a phone) and a second one from an online booking (with an email).
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  for (const [name, phone, email] of [["Jamy Rivera", "785-555-0101", ""], ["Jamie Rivera", "", "jamie@example.com"]]) {
    await page.getByLabel("Name").fill(name!);
    await page.getByLabel("Phone (optional)").fill(phone!);
    await page.getByLabel("Email (optional)").fill(email!);
    await page.getByRole("button", { name: /^Add / }).click();
    await expect(page.getByRole("status").filter({ hasText: `${name} was added.` })).toBeVisible();
  }
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await bookAppointment(page, { client: "Jamie Rivera", date: plusDays(today, 2), time: "10:00" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  await page.goto("/clients");
  await page.getByRole("link", { name: "Jamy Rivera" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Jamy Rivera" })).toBeVisible();
  const card = page.getByRole("region", { name: "Duplicate record?" });
  await card.getByRole("button", { name: "Merge another record into this one…" }).click();
  const merge = card.getByRole("button", { name: "Merge records" });
  await expect(merge).toBeDisabled();
  await card.getByLabel("Duplicate record").selectOption({ label: "Jamie Rivera · jamie@example.com" });
  await expect(card).toContainText("Everything for Jamie Rivera");
  await expect(card).toContainText("This can't be undone.");
  await expectAccessible(page, "merge clients");
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));

  await card.getByRole("checkbox", { name: "I understand Jamie Rivera is merged for good." }).check();
  await merge.click();
  await expect(page.getByRole("status").filter({ hasText: "Jamie Rivera was merged into Jamy Rivera." })).toBeVisible();
  // The email came over, and the page shows the moved visit.
  await expect(page.getByRole("heading", { level: 1, name: "Jamy Rivera" })).toBeVisible();
  await expect(page.getByText("jamie@example.com").first()).toBeVisible();
  await expectAccessible(page, "client after merge");

  await page.goto("/clients");
  await expect(page.getByRole("link", { name: "Jamy Rivera" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Jamie Rivera" })).toHaveCount(0);
});
