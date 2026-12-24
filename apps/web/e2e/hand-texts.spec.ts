import { expect, test } from "@playwright/test";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

test("text reminders by hand: tomorrow's clients, tap to open the text, mark and change day", async ({ page }, info) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const b = `/api/businesses/${me.businesses[0].id}`;
  const headers = { "x-sas-request": "1" };
  const today = await page.evaluate((timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date()), me.businesses[0].timezone as string);
  const book = async (name: string, phone: string | undefined, days: number, startMinute: number) => {
    const clientId = (await (await page.request.post(`${b}/clients`, { headers, data: { name, ...(phone ? { phone } : {}) } })).json()).id as string;
    const r = await page.request.post(`${b}/appointments`, { headers, data: { staffUserId: me.user.id, clientId, date: plusDays(today, days), startMinute, durationMinutes: 60, allowOutsideHours: true } });
    expect(r.ok()).toBe(true);
  };
  await book("Jamie Rivera", "(785) 555-0142", 1, 600);
  await book("Avery Stone", undefined, 1, 720);
  await book("Morgan Lee", "785-555-0143", 2, 660);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByRole("link", { name: "Text reminders" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Text reminders" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Tomorrow, / })).toBeVisible();
  const left = page.getByRole("status").filter({ hasText: /left to text|All done|Nobody/ });
  await expect(left).toHaveText("1 client left to text.");
  const jamie = page.getByRole("listitem").filter({ hasText: "Jamie Rivera" });
  await expect(jamie).toContainText("10:00 AM");
  await expect(jamie).toContainText("Hasn't said yes to texts yet");
  await expect(page.getByRole("region", { name: "No number to text" })).toContainText("Avery Stone");
  await expectAccessible(page, "text reminders by hand");

  await jamie.getByRole("button", { name: /^They said yes/ }).click();
  await expect(jamie).not.toContainText("Hasn't said yes");
  const link = jamie.getByRole("link", { name: "Text it to Jamie Rivera" });
  const href = decodeURIComponent((await link.getAttribute("href"))!);
  // Android opens an empty text with the iPhone's form of the link (owner, 2026-12-24).
  const android = /android/i.test(info.project.use.userAgent ?? "");
  expect(href.startsWith(android ? "sms:+17855550142?body=Healing" : "sms:+17855550142?&body=Healing")).toBe(true);
  expect(href).toMatch(/body=Healing Hands Massage: Reminder of your appointment \w{3}, \w{3} \d+ at 10:00 AM\. To change it, reply to this text/);
  expect(href).not.toContain("Jamie");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void ((window as unknown as { copied: string }).copied = t) } }));
  await jamie.getByRole("button", { name: "Copy message to Jamie Rivera" }).click();
  await expect(jamie.getByRole("status")).toHaveText("Copied. Paste it into your text.");
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(href.split("body=")[1]);
  // The test browser has no texting app: only the tap itself is checked.
  await page.evaluate(() => document.addEventListener("click", (e) => (e.target as Element).closest('a[href^="sms:"]') && e.preventDefault()));
  await link.click();
  await expect(jamie).toContainText("✓ Texted at");
  await expect(left).toHaveText("All done for this day.");
  await expectAccessible(page, "text reminders, texted");
  await jamie.getByRole("button", { name: "Not sent to Jamie Rivera" }).click();
  await expect(left).toHaveText("1 client left to text.");

  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Morgan Lee" })).toContainText("11:00 AM");
  await expect(jamie).toHaveCount(0);

  // Fits a 320px phone and text at 200%.
  const size = page.viewportSize()!;
  for (const [width, font] of [[320, ""], [size.width, "200%"]] as const) {
    await page.setViewportSize({ width, height: size.height });
    await page.evaluate((f) => (document.documentElement.style.fontSize = f), font);
    const over = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(over, `${width}px ${font}`).toBeLessThanOrEqual(0);
  }
});
