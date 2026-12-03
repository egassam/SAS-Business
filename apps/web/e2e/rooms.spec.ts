import { expect, test, type Page } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice, plusDays } from "./helpers";

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test("rooms: add rooms, limit a service to one, and visits take a free room", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Rooms/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rooms" })).toBeVisible();
  await expect(page.getByText("No rooms yet.")).toBeVisible();
  await expectAccessible(page, "rooms (none)");
  await noHorizontalScroll(page);

  // A name is needed, and names are unique.
  await page.getByRole("button", { name: "Add room" }).click();
  await expect(page.getByLabel("Room name")).toHaveAccessibleDescription(/Enter/);
  await expect(page.getByLabel("Room name")).toBeFocused();
  await page.getByLabel("Room name").fill("Room 1");
  await page.getByRole("button", { name: "Add room" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Room 1 added." })).toBeVisible();
  await expect(page.getByLabel("Room name")).toBeFocused();
  await page.getByLabel("Room name").fill("Room 2");
  await page.getByRole("button", { name: "Add room" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Room 2 added." })).toBeVisible();
  await page.getByLabel("Room name").fill("room 1");
  await page.getByRole("button", { name: "Add room" }).click();
  await expect(page.getByLabel("Room name")).toHaveAccessibleDescription(/already a room with that name/);

  // The 60-minute massage only uses Room 2.
  const service = page.getByRole("group", { name: "60-minute massage", exact: true });
  await expect(service.getByRole("checkbox", { name: /Uses a room/ })).toBeChecked();
  await service.getByRole("checkbox", { name: "Room 2" }).check();
  await expect(page.getByRole("status").filter({ hasText: "60-minute massage uses Room 2." })).toBeVisible();
  await expect(service.getByRole("checkbox", { name: "Room 2" })).toBeChecked();
  await expectAccessible(page, "rooms with services");
  await noHorizontalScroll(page);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-rooms.png`, fullPage: true });

  // A booking takes Room 2, and the schedule shows it.
  const day = plusDays(new Date().toISOString().slice(0, 10), 7);
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: day, time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  const visit = page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera.*Room 2/ });
  await expect(visit).toBeVisible();

  // The visit's room can be changed, but not to a room the service doesn't use.
  await visit.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Room", { exact: true })).toHaveValue(/.+/);
  await dialog.getByLabel("Room", { exact: true }).selectOption({ label: "Room 1" });
  await dialog.getByRole("button", { name: "Change room" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This service can't use that room.");
  await expectAccessible(page, "visit with a room");
  await dialog.getByRole("button", { name: "Close" }).click();

  // Rename and close a room.
  await page.getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Rooms/ }).click();
  await page.getByRole("button", { name: "Rename Room 1" }).click();
  await page.getByLabel("New room name").fill("Blue room");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Renamed to Blue room." })).toBeVisible();
  await page.getByRole("button", { name: "Close Blue room" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Blue room is closed." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen Blue room" })).toBeVisible();
  await expectAccessible(page, "rooms, one closed");
  await noHorizontalScroll(page);
});
