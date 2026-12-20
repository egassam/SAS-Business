import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, wholeNote } from "./helpers";

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

/** Calls the app's API from the signed-in page. */
const call = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ({ method, path, body }) => {
      const me = await (await fetch("/api/auth/me")).json();
      const r = await fetch(`/api/businesses/${me.businesses[0].id}${path}`, {
        method,
        headers: { "content-type": "application/json", "x-sas-request": "1" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, json: await r.json().catch(() => null), userId: me.user.id as string };
    },
    { method, path, body },
  );

test("intake extras: the owner's own questions, a drawn signature, and a chiropractic SOAP note", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const clientId = (await call(page, "POST", "/clients", { name: "Jamie Rivera", phone: "555-010-0123", email: "jamie@example.com" })).json.id as string;

  // The owner adds two questions.
  await page.goto("/intake-settings");
  await expect(page.getByRole("heading", { name: "Your own questions" })).toBeVisible();
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question 1 wording").fill("How did you hear about us?");
  await page.getByLabel("Kind of answer for question 1").selectOption({ label: "Pick one" });
  await page.getByLabel("Choices for question 1").fill("A friend");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Question 1: add at least 2 choices." })).toBeVisible();
  await page.getByLabel("Choices for question 1").fill("A friend\nOnline\nWalked by");
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question 2 wording").fill("Are you OK with our studio cat?");
  await page.getByRole("checkbox", { name: "Clients must answer question 2" }).check();
  await page.getByRole("button", { name: "Move question 2 up" }).click();
  await expect(page.getByLabel("Question 1 wording")).toHaveValue("Are you OK with our studio cat?");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved. Forms signed from now on use this wording")).toBeVisible();
  await expectAccessible(page, "intake settings with questions");
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(test.info().project.use.viewport ?? { width: 412, height: 839 });

  // The client answers them and draws a signature.
  await page.goto(`/clients/${clientId}`);
  const section = page.getByRole("region", { name: "Intake forms" });
  await section.getByRole("button", { name: "Get a link" }).click();
  const link = await section.getByLabel(/Link for the client/).inputValue();
  const client = await page.context().newPage();
  await client.goto(link);
  await expect(client.getByRole("group", { name: "A few more questions from Healing Hands Massage" })).toBeVisible();
  await client.getByLabel("Date of birth").fill("1985-04-12");
  await client.getByLabel("Emergency contact's name").fill("Sam Rivera");
  await client.getByLabel("Emergency contact's phone").fill("555-010-0199");
  await client.getByRole("group", { name: "Have you had a professional massage before?" }).getByRole("radio", { name: "No" }).check();
  await client.getByRole("checkbox", { name: "I have read and agree to the above." }).check();
  await client.getByRole("radio", { name: "Draw my signature" }).check();
  await client.getByLabel("Your full name").fill("Jamie Rivera");
  await client.getByRole("button", { name: "Sign and send" }).click();
  const summary = client.getByRole("alert").filter({ hasText: "Please check these" });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole("link", { name: "Choose yes or no." })).toBeVisible();
  await expect(summary.getByRole("link", { name: "Draw your signature in the box, or choose to type your name." })).toBeVisible();
  await expectAccessible(client, "intake page with questions and a drawn signature");
  await client.getByRole("group", { name: "Are you OK with our studio cat?" }).getByRole("radio", { name: "Yes" }).check();
  await client.getByRole("group", { name: "How did you hear about us? (optional)" }).getByRole("radio", { name: "Online" }).check();
  // Draw a zig-zag in the box.
  const pad = client.getByRole("img", { name: /Signature box/ });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await client.mouse.move(box.x + 20, box.y + box.height / 2);
  await client.mouse.down();
  for (let i = 1; i <= 10; i++) await client.mouse.move(box.x + 20 + i * 20, box.y + box.height / 2 + (i % 2 ? -15 : 15));
  await client.mouse.up();
  await expect(client.getByRole("img", { name: "Your drawn signature" })).toBeVisible();
  await client.setViewportSize({ width: 320, height: 800 });
  expect(await sideways(client)).toBeLessThanOrEqual(0);
  await client.getByRole("button", { name: "Sign and send" }).click();
  await expect(client.getByRole("heading", { name: "Thank you, your forms are sent" })).toBeFocused();
  await client.close();

  // Staff see the answers with the question wording, and the drawn signature.
  await page.reload();
  await section.getByRole("link", { name: /Health history ·/ }).click();
  const extra = page.getByRole("region", { name: "Extra questions" });
  await expect(extra).toContainText("Are you OK with our studio cat?");
  await expect(extra).toContainText("Online");
  await expect(page.getByRole("img", { name: "Signature drawn by Jamie Rivera" })).toBeVisible();
  await expect(page.getByText("Drawn signature, with the name typed")).toBeVisible();
  await expectAccessible(page, "signed form with extra questions");

  // As a chiropractor, a new note has the chiropractic fields (and no massage pressure).
  const me = await call(page, "GET", "/team");
  const changed = await call(page, "PUT", `/team/members/${me.userId}`, { role: "owner", specialty: "chiropractic" });
  expect(changed.status).toBe(200);
  const noteId = (await call(page, "POST", "/notes", { clientId })).json.id as string;
  await page.goto(`/notes/${noteId}`);
  await wholeNote(page);
  await expect(page.getByRole("heading", { level: 1, name: "SOAP note: Chiropractic" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Pressure" })).toHaveCount(0);
  await page.getByLabel("Subjective").fill("Low back pain after lifting.");
  await page.getByRole("group", { name: "Segments adjusted" }).getByRole("checkbox", { name: "L4", exact: true }).check();
  await page.getByRole("group", { name: "Adjusting techniques" }).getByRole("checkbox", { name: "Diversified" }).check();
  await page.getByLabel("Range of motion").fill("Flexion 70°");
  await expectAccessible(page, "chiropractic SOAP note");
  await page.getByRole("button", { name: "Save now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Draft saved." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("group", { name: "Segments adjusted" }).getByRole("checkbox", { name: "L4", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Sign and lock" }).click();
  await page.getByRole("button", { name: "Yes, sign it" }).click();
  const view = page.getByRole("article", { name: "Note" });
  await expect(view).toContainText("Segments adjusted");
  await expect(view).toContainText("L4");
  await expect(view).toContainText("Flexion 70°");
  await expectAccessible(page, "signed chiropractic note");
});
