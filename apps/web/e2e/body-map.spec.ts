import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, wholeNote } from "./helpers";

/** Body map on SOAP notes and the intake form (owner, 2026-12-20). */

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Taps the drawing at a point given in the drawing's own units (220 x 224). */
async function tapDrawing(svg: Locator, x: number, y: number) {
  const box = (await svg.boundingBox())!;
  await svg.click({ position: { x: (x / 220) * box.width, y: (y / 224) * box.height } });
}

async function narrowAndLarge(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("the client marks where it hurts; the therapist marks, notes and draws, comparing with last visit", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id}`;
  const post = async (url: string, data: object) => {
    const r = await page.request.post(`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const clientId = (await post("/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).id as string;

  // The client's form: tap the lower back for pain, and add numbness in the left calf from the list.
  const { token } = await post(`/clients/${clientId}/intake/requests`, { kinds: ["health_history"], mode: "link" });
  const client = await page.context().newPage();
  await client.goto(`/intake#${token}`);
  await client.getByLabel("Date of birth").fill("1985-04-12");
  await client.getByLabel("Emergency contact's name").fill("Sam Rivera");
  await client.getByLabel("Emergency contact's phone").fill("555-010-0199");
  await client.getByRole("radio", { name: "Medium" }).check();
  await client.getByRole("group", { name: "Have you had a professional massage before?" }).getByRole("radio", { name: "Yes" }).check();
  await client.getByLabel("What brings you in? (optional)").fill("Sore after moving house");
  const where = client.getByRole("group", { name: "Show us where (optional)" });
  await expect(where.getByRole("radio", { name: "Pain" })).toBeChecked();
  await expect(where.getByRole("radio", { name: "Trigger point" })).toHaveCount(0); // a therapist's word, not on the client's form
  await expect(where.getByRole("radio", { name: "Draw" })).toHaveCount(0);
  await tapDrawing(where.locator("svg.diagram-svg"), 165, 83); // the lower back, on the back figure
  await expect(where.getByRole("status")).toHaveText("Added pain: lower back.");
  await where.getByLabel("Area").selectOption({ label: "Left calf" });
  await where.getByLabel("Kind").selectOption({ label: "Numbness or tingling" });
  await where.getByRole("button", { name: "Add mark" }).click();
  await expect(where.getByRole("button", { name: "Remove Numbness or tingling, left calf" })).toBeVisible();
  await expect(where.getByRole("button", { name: "Remove Pain, lower back" })).toBeVisible();
  await expectAccessible(client, "intake form with body map");
  if (process.env.SCREENSHOT_DIR) await where.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-intake-body-map.png` });
  await narrowAndLarge(client);
  await client.getByLabel("Your full name").fill("Jamie Rivera");
  await client.getByRole("button", { name: "Sign and send" }).click();
  await expect(client.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeFocused();
  await client.close();

  // A new note starts with the client's spots and words, already in place (owner, 2026-12-22).
  const filled = (await post("/notes", { clientId })).id;
  await page.goto(`/notes/${filled}`);
  await wholeNote(page);
  await expect(page.getByLabel("Subjective")).toHaveValue(/^From the client's form, .+:\nWhat brings them in: Sore after moving house$/);
  await expect(page.getByLabel("Subjective")).toHaveAccessibleDescription(/Filled in from the client's form: check it with them\./);
  const start = page.getByRole("group", { name: "Body map" });
  await expect(start.getByRole("button", { name: "Remove Pain, lower back" })).toBeVisible();
  await expect(start.getByRole("button", { name: "Remove Numbness or tingling, left calf" })).toBeVisible();
  await expect(start.getByText("These are on today's map below.")).toBeVisible();
  await expect(start.getByRole("button", { name: "Add the client's marks" })).toHaveCount(0);
  const kept = await (await page.request.get(`${base}/notes/${filled}`)).json();
  expect(Math.abs(kept.content.marks[0].x - 165)).toBeLessThan(2); // the very spot they tapped
  expect(Math.abs(kept.content.marks[0].y - 83)).toBeLessThan(2);
  await expectAccessible(page, "note filled in from the client's form");
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-filled-note.png`, fullPage: true });
  await narrowAndLarge(page);
  // Taken off, it can be put back.
  await start.getByRole("button", { name: "Remove Pain, lower back" }).click();
  await expect(start.getByRole("button", { name: "Add the client's marks" })).toBeVisible();
  await page.getByRole("button", { name: "Sign and lock" }).click();
  await page.getByRole("button", { name: "Yes, sign it" }).click();
  await expect(page.getByText(/only the client's own words from their form/)).toBeVisible();

  // Last visit's note, with a mark.
  const first = (await post("/notes", { clientId, content: { subjective: "First visit.", areas: ["upper_back"], marks: [{ region: "upper_back", kind: "tension", note: "rope-like" }] } })).id;
  await post(`/notes/${first}/sign`, {});
  const second = (await post("/notes", { clientId, content: { subjective: "" } })).id;

  await page.goto(`/notes/${second}`);
  await wholeNote(page);
  const map = page.getByRole("group", { name: "Body map" });
  const last = map.getByRole("region", { name: /^Last visit,/ });
  await expect(last).toContainText("Tension or knot: Upper back (rope-like)");
  const fromForm = map.getByRole("region", { name: /^Client marked on their form,/ });
  await expect(fromForm).toContainText("Pain: Lower back");
  await expect(fromForm).toContainText("Numbness or tingling: Left calf");

  // Copy last visit's map in, then add the client's marks.
  await last.getByRole("button", { name: "Copy last visit's map" }).click();
  await expect(map.getByRole("checkbox", { name: "Upper back" })).toBeChecked();
  await fromForm.getByRole("button", { name: "Add the client's marks" }).click();
  await expect(map.getByRole("button", { name: "Remove Pain, lower back" })).toBeVisible();

  // A trigger point tapped on the drawing, with a note.
  await map.getByRole("radio", { name: "Trigger point" }).check();
  await tapDrawing(map.locator("svg.diagram-svg").last(), 165, 31); // back of the neck
  await expect(map.getByRole("status")).toHaveText("Added trigger point: back of neck.");
  await map.getByLabel("Note for Trigger point, back of neck").fill("referred pain to head");

  // A freehand line, then undo and draw again.
  await map.getByRole("radio", { name: "Draw" }).check();
  const svg = map.locator("svg.diagram-svg").last();
  const drawLine = async () => {
    await svg.scrollIntoViewIfNeeded();
    const box = (await svg.boundingBox())!;
    const at = (x: number, y: number) => ({ x: box.x + (x / 220) * box.width, y: box.y + (y / 224) * box.height });
    await page.mouse.move(at(140, 50).x, at(140, 50).y);
    await page.mouse.down();
    for (const [x, y] of [[150, 55], [160, 60], [170, 62]] as const) await page.mouse.move(at(x, y).x, at(x, y).y, { steps: 3 });
    await page.mouse.up();
  };
  await drawLine();
  await expect(map.getByRole("button", { name: "Undo last line" })).toBeVisible();
  await map.getByRole("button", { name: "Undo last line" }).click();
  await expect(map.getByRole("button", { name: "Undo last line" })).toHaveCount(0);
  await drawLine();
  await expect(map.locator("path.map-stroke")).toHaveCount(1);
  await expectAccessible(page, "soap note with body map");
  if (process.env.SCREENSHOT_DIR) await map.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${test.info().project.name}-body-map.png` });
  await narrowAndLarge(page);

  await page.getByLabel("Subjective").fill("Lower back pain since moving house.");
  await page.getByRole("button", { name: "Save now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Draft saved." })).toBeVisible();

  // Saved: the marks, notes and drawing come back.
  await page.reload();
  await expect(map.getByLabel("Note for Trigger point, back of neck")).toHaveValue("referred pain to head");
  await expect(map.locator("path.map-stroke")).toHaveCount(1);

  // Signed: read-only, the marks in words.
  await page.getByRole("button", { name: "Sign and lock" }).click();
  await page.getByRole("button", { name: "Yes, sign it" }).click();
  const view = page.getByRole("article", { name: "Note" });
  await expect(view).toContainText("Trigger point: Back of neck (referred pain to head)");
  await expect(view).toContainText("Tension or knot: Upper back (rope-like)");
  await expect(view).toContainText("Pain: Lower back");
  await expect(view).toContainText("Has a drawing (1 line).");
  await expectAccessible(page, "signed note with body map");
});
