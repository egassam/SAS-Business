import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, wholeNote } from "./helpers";

/** Start a SOAP note from the last visit's note (owner, 2026-12-20). Fake data only. */

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function narrowAndLarge(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("start from last visit: fill in, undo, change one part, warned about the rest at signing", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id}`;
  const post = async (url: string, data: object) => {
    const r = await page.request.post(`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const clientId = (await post("/clients", { name: "Jamie Rivera" })).id as string;
  const last = (
    await post("/notes", {
      clientId,
      content: {
        subjective: "Tight shoulders from desk work.",
        objective: "Knots in upper back.",
        assessment: "Muscle tension.",
        plan: "Rebook in 2 weeks.",
        areas: ["upper_back"],
        pressure: "Firm",
        techniques: ["Deep tissue"],
        painBefore: 6,
        painAfter: 3,
      },
    })
  ).id;
  await post(`/notes/${last}/sign`, {});
  const today = (await post("/notes", { clientId, content: {} })).id;

  await page.goto(`/notes/${today}`);
  await wholeNote(page);
  const card = page.getByRole("region", { name: "Last visit's note" });
  await expect(card).toContainText("not the pain numbers");
  await expectAccessible(page, "new note with Start from last visit");
  await narrowAndLarge(page);

  await card.getByRole("button", { name: "Start from last visit" }).click();
  const subjective = page.getByLabel("Subjective");
  await expect(subjective).toHaveValue("Tight shoulders from desk work.");
  await expect(page.getByLabel("Plan")).toHaveValue("Rebook in 2 weeks.");
  await expect(page.getByRole("radio", { name: "Firm" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Deep tissue" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Upper back" })).toBeChecked();
  await expect(page.getByLabel("Before the session")).toHaveValue(""); // today's pain is today's
  await expect(subjective).toHaveAccessibleDescription(/From last visit: change it for today/);
  await expectAccessible(page, "note filled in from last visit");

  // Undo puts it back, then start again.
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(subjective).toHaveValue("");
  await card.getByRole("button", { name: "Start from last visit" }).click();

  // Change the Subjective for today; the others are still as copied.
  await subjective.fill("Shoulders better; low back sore after moving.");
  await expect(subjective).not.toHaveAccessibleDescription(/From last visit/);
  await page.getByRole("button", { name: "Save now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Draft saved." })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Plan")).toHaveAccessibleDescription(/From last visit/); // kept after saving

  await page.getByRole("button", { name: "Sign and lock" }).click();
  const confirm = page.getByRole("alert").filter({ hasText: "Sign this note?" });
  await expect(confirm).toContainText("Still word for word from last visit: Objective, Assessment, Plan.");
  await expectAccessible(page, "sign warning for copied parts");
  await confirm.getByRole("button", { name: "Sign anyway" }).click();
  await expect(page.getByText(/^Signed by /)).toBeVisible();
  const signed = page.getByRole("article", { name: "Note" });
  await expect(signed).toContainText("Shoulders better; low back sore after moving.");
  await expect(signed).toContainText("Rebook in 2 weeks.");
  await expect(page.getByRole("region", { name: "Last visit's note" })).toHaveCount(0);
});
