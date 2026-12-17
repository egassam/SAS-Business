import { expect, test, type Page } from "@playwright/test";
import { massagePractice } from "./helpers";

/** What sticks out past the right edge of the screen (for the failure message). */
async function overflowing(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("main *"))) {
      const r = el.getBoundingClientRect();
      const h = el as HTMLElement;
      if (r.width > 0 && (r.right > width + 0.5 || h.scrollWidth > h.clientWidth + 1)) out.push(`${el.tagName.toLowerCase()}.${h.className} "${(el.textContent ?? "").trim().slice(0, 30)}" right=${Math.round(r.right)} w=${Math.round(r.width)} sw=${h.scrollWidth} cw=${h.clientWidth} ws=${getComputedStyle(h).whiteSpace}`);
    }
    return out.slice(0, 40);
  });
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow, (await overflowing(page)).join("\n")).toBeLessThanOrEqual(0);
}

// Fake client only. Found 2026-12-17: the client page scrolled sideways at 320px with 200% text.
test("client page: no sideways scroll at 320px wide, with normal and 200% text", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Alexandra Montgomery-Fitzgerald");
  await page.getByLabel("Phone (optional)").fill("555-010-0123");
  await page.getByLabel("Email (optional)").fill("alexandra.montgomery-fitzgerald@example.com");
  await page.getByRole("button", { name: "Add client" }).click();
  await page.getByRole("link", { name: "Open their page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Alexandra Montgomery-Fitzgerald" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Contact details" })).toContainText("555-010-0123");

  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-client-page-200.png`, fullPage: true });
});
