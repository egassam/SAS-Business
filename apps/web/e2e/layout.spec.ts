import { expect, test } from "@playwright/test";
import { massagePractice } from "./helpers";

// Owner, 2026-12-14: on the phone the bottom tab bar scrolled up and down with the page, leaving blank space below it.
test("phone: the tab bar stays at the bottom of the screen while the page scrolls, also after the screen shrinks and grows back", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the tab bar is a phone layout");
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const c = await (await page.request.fetch(`/api/businesses/${me.businesses[0].id}/clients`, { method: "POST", headers: { "x-sas-request": "1" }, data: { name: "Jamie Rivera", email: "jamie.layout@example.com" } })).json();
  await page.goto(`/clients/${c.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Jamie Rivera" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" });
  const atBottom = async () => {
    const box = (await nav.boundingBox())!;
    const height = page.viewportSize()!.height;
    expect(Math.round(box.y + box.height)).toBe(height);
    // The page itself never scrolls; only the content area above the tab bar does.
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  };
  await atBottom();
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 3000);
  await page.evaluate(() => window.scrollTo(0, 2000));
  await atBottom();
  // The on-screen keyboard opening and closing: the screen shrinks, then grows back.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: Math.round(size.height * 0.55) });
  await page.setViewportSize(size);
  await atBottom();
});
