import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { emailedCode, uid } from "./helpers";

// A small 8x8 PNG used as a fake business logo.
const LOGO_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQ9buBFTEMLQkAXtlQwTWdBQcAAAAASUVORK5CYII=";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page, label: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    const summary = results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
    expect(summary, `${label} (${scheme}) accessibility violations`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Saves screenshots when SCREENSHOT_DIR is set (for reviews; never contains real data). */
async function snap(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${info.project.name}-${name}.png`, fullPage: true });
}

const email = () => `e2e${uid()}@example.com`;

test("sign-in screen is accessible and keyboard-first", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expectAccessible(page, "sign in");
  await expectNoHorizontalScroll(page);
  const firstFocusable = await page.evaluate(
    () => document.querySelector<HTMLElement>("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])")?.textContent,
  );
  expect(firstFocusable).toBe("Skip to main content");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await skip.focus();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("registration shows errors that screen readers can find", async ({ page }) => {
  await page.goto("/register");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert")).toContainText("Please fix the highlighted fields.");
  const pw = page.getByLabel("Password");
  await expect(pw).toHaveAttribute("aria-invalid", "true");
  await expect(pw).toHaveAccessibleDescription(/At least 12 characters.*Use at least 12 characters/);
  await expectAccessible(page, "register with errors");
});

test("a healthcare owner signs up, sets up the business, turns on two-step sign-in and uses the coach", async ({ page }, info) => {
  test.setTimeout(90_000); // about 22 seconds on its own, more when the machine is busy
  const email = `dana${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Dana Owner");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Set up your business" })).toBeVisible();
  await expectAccessible(page, "setup step 1");
  await page.getByLabel("Business name").fill("Sunrise Family Clinic");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "Medical office" }).check();
  await expectAccessible(page, "setup step 2");
  await snap(page, info, "1-business-type");
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("checkbox", { name: /Scheduling/ })).toBeChecked();
  await expectAccessible(page, "setup step 3");
  await page.getByRole("button", { name: "Finish setup" }).click();

  await expect(page.getByRole("heading", { name: "Turn on two-step sign-in" })).toBeVisible();
  await expectAccessible(page, "two-step");
  const code = await emailedCode(email, () => page.getByRole("button", { name: "Email me a code" }).click());
  await expect(page.getByRole("status").filter({ hasText: "We emailed a code" })).toBeVisible();
  await expectAccessible(page, "two-step, code sent");
  await snap(page, info, "2-two-step");
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your account is protected" })).toBeVisible();
  await page.getByRole("link", { name: "Go to your dashboard" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Welcome, Dana" })).toBeVisible();
  await expectAccessible(page, "dashboard");
  await expectNoHorizontalScroll(page);
  if (info.project.name === "phone") {
    // Phones: the tab bar sits at the bottom of the screen, within thumb reach.
    const nav = await page.getByRole("navigation", { name: "Main" }).boundingBox();
    const viewport = page.viewportSize()!;
    expect(nav!.y + nav!.height).toBeGreaterThan(viewport.height - 2);
  }

  // Help is on every screen and opens the coach in a window; focus goes back to Help when it closes.
  const help = page.getByRole("button", { name: "Help" });
  await help.click();
  const coach = page.getByRole("dialog", { name: "AI coach" });
  await expect(coach).toBeVisible();
  await coach.getByLabel("Your question").fill("How do I set up reminders? Text me at 555-123-4567");
  await coach.getByRole("button", { name: "Ask the coach" }).click();
  await expect(coach.getByRole("log")).toContainText(/turn on reminders/i);
  await expect(coach.getByText(/personal details .* were removed/)).toBeVisible();
  await expectAccessible(page, "help window with coach reply");
  await snap(page, info, "3-dashboard");
  await coach.getByRole("button", { name: "Close" }).click();
  await expect(coach).toBeHidden();
  await expect(help).toBeFocused();
  // The conversation stays while you move to another screen.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients", exact: true }).click();
  await page.getByRole("button", { name: "Help" }).click();
  await expect(page.getByRole("dialog", { name: "AI coach" }).getByRole("log")).toContainText(/turn on reminders/i);
  await page.keyboard.press("Escape");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await expectAccessible(page, "more");
  await page.getByRole("link", { name: /Activity log/ }).click();
  await expect(page.getByRole("heading", { name: "Activity log" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "AI coach used" })).toBeVisible();
  await expectAccessible(page, "activity log");
  await snap(page, info, "4-activity");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Modules/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Modules" })).toBeVisible();
  await expectAccessible(page, "modules");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Account and security/ }).click();
  await expect(page.getByText(/For your account:\s*On/)).toBeVisible();
  await expectAccessible(page, "account");

  // Branding: logo, name and a hard-to-read color that the app must make readable.
  await page.getByRole("link", { name: "Branding", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Branding" })).toBeVisible();
  await expectAccessible(page, "branding");
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from(LOGO_PNG, "base64") });
  await expect(page.getByRole("status").filter({ hasText: "Your logo was uploaded." })).toBeVisible();
  await expect(page.getByRole("img", { name: /Current logo/ })).toBeVisible();
  await page.getByLabel("Name shown in the app").fill("Sunrise Massage & Wellness");
  await page.getByLabel("Color code").fill("#ffeb3b");
  await expect(page.getByText(/This color is light/)).toBeVisible();
  // The message shows where you can see it, even on a phone scrolled down to the Save button.
  await page.getByRole("button", { name: "Save branding" }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your branding was saved." })).toBeInViewport();
  await expect(page.getByRole("banner")).toContainText("Sunrise Massage & Wellness");
  await expectAccessible(page, "branding with custom color");
  await snap(page, info, "5-branding");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home", exact: true }).click();
  await expectAccessible(page, "dashboard with custom branding");
  await snap(page, info, "6-branded-dashboard");
});

test("text can be zoomed to 200% without losing content", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
