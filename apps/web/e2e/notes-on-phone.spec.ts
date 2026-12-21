import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

/** SOAP notes on a phone (owner, 2026-12-20). Fake data only. */

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
async function narrowAndLarge(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("notes to finish, one part at a time, quick phrases, saved as typed (even after the signal drops), on every note type", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  const phone = info.project.name === "phone";
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const ownerId = me.user.id as string;
  const base = `/api/businesses/${businessId}`;
  const send = async (method: "post" | "put", url: string, data: object) => {
    const r = await page.request[method](`${base}${url}`, { headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  // A new business counts notes from yesterday (owner, 2026-12-21); this one's visits go back two days.
  if (!process.env.E2E_BASE_URL) {
    const admin = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
    await admin.connect();
    await admin.query("UPDATE businesses SET notes_due_from = CURRENT_DATE - 14 WHERE id = $1", [businessId]).finally(() => admin.end());
  }
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const daysAgo = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const jamie = (await send("post", "/clients", { name: "Jamie Rivera" })).id as string;
  const pat = (await send("post", "/clients", { name: "Pat Doe" })).id as string;
  await send("post", "/appointments", { staffUserId: ownerId, clientId: jamie, date: daysAgo(1), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
  await send("post", "/appointments", { staffUserId: ownerId, clientId: pat, date: daysAgo(2), startMinute: 660, durationMinutes: 60, recurrence: null, allowOutsideHours: true });

  // The home screen lists the visits that still need a note.
  await page.goto("/");
  const card = page.getByRole("region", { name: /Notes to finish/ });
  await expect(card.getByRole("heading", { name: "Notes to finish (2)" })).toBeVisible();
  await expectAccessible(page, "home with notes to finish");
  await card.getByRole("button", { name: /^Write note for Jamie Rivera/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "SOAP note" })).toBeVisible();

  // A phone shows one part at a time (with a tip about talking instead of typing); a wider screen the whole note.
  const toggle = page.getByRole("button", { name: "One part at a time" });
  await expect(toggle).toHaveAttribute("aria-pressed", phone ? "true" : "false");
  if (phone) {
    await expect(page.getByText(/tap the microphone on your phone's keyboard/)).toBeVisible();
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(page.getByText(/tap the microphone/)).toHaveCount(0);
  } else {
    await toggle.click();
  }
  await expect(page.getByRole("heading", { name: /Part 1 of 5\s*Subjective/ })).toBeVisible();
  await expect(page.getByLabel("Objective")).toHaveCount(0);

  // Quick phrases: saved once, tapped in.
  await page.getByRole("button", { name: "Quick phrases for Subjective" }).click();
  const phrasesBox = page.getByRole("group", { name: "Quick phrases for Subjective" });
  await expect(phrasesBox.getByText("No phrases yet.")).toBeVisible();
  await phrasesBox.getByLabel("New phrase").fill("Client reports tight shoulders from desk work.");
  await phrasesBox.getByRole("button", { name: "Save phrase" }).click();
  await expect(phrasesBox.getByRole("status")).toHaveText("Phrase saved.");
  await page.getByLabel("Subjective", { exact: true }).fill("Back for a follow-up.");
  await phrasesBox.getByRole("button", { name: "Client reports tight shoulders from desk work." }).click();
  await expect(page.getByLabel("Subjective", { exact: true })).toHaveValue("Back for a follow-up. Client reports tight shoulders from desk work.");
  await expectAccessible(page, "note, one part at a time, quick phrases");
  await narrowAndLarge(page);

  // Next goes to the next part, its heading focused; it's saved without pressing anything.
  await page.getByRole("button", { name: "Next: Objective" }).click();
  await expect(page.getByRole("heading", { name: /Part 2 of 5\s*Objective/ })).toBeFocused();
  await page.getByLabel("Objective").fill("Trigger points in upper trapezius.");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  // No signal: it says so, keeps trying, and saves when the signal is back.
  await context.setOffline(true);
  await page.getByLabel("Objective").fill("Trigger points in upper trapezius, left worse.");
  await expect(page.getByRole("alert").filter({ hasText: "Not saved: no connection." })).toBeVisible({ timeout: 15_000 });
  await context.setOffline(false);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await page.getByRole("button", { name: "Next: Objective" }).click();
  await expect(page.getByLabel("Objective")).toHaveValue("Trigger points in upper trapezius, left worse.");

  // The last part has the details and Sign.
  for (const next of ["Next: Assessment", "Next: Plan", "Next: Session details"]) await page.getByRole("button", { name: next }).click();
  await expect(page.getByRole("button", { name: "Sign and lock" })).toBeVisible();
  await expectAccessible(page, "note, session details part");
  await narrowAndLarge(page);
  await page.getByRole("button", { name: "Back: Plan" }).click();
  await page.getByLabel("Plan").fill("Rebook in 2 weeks.");
  await page.getByRole("button", { name: "Next: Session details" }).click();
  await page.getByRole("button", { name: "Sign and lock" }).click();
  await page.getByRole("button", { name: "Yes, sign it" }).click();
  await expect(page.getByText(/^Signed by/)).toBeVisible();

  // The list now has only Pat's visit.
  await page.goto("/notes/to-finish");
  await expect(page.getByRole("heading", { level: 1, name: "Notes to finish" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Write note for Pat Doe/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Jamie Rivera/ })).toHaveCount(0);
  // The evening email's on/off (owner, 2026-12-21).
  const evening = page.getByLabel("Email me in the evening when I have notes to finish");
  await expect(evening).toBeChecked();
  await expectAccessible(page, "notes to finish");
  await narrowAndLarge(page);
  await evening.uncheck();
  await expect(page.getByRole("status").filter({ hasText: "Saved: no evening email." })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Email me in the evening when I have notes to finish")).not.toBeChecked();
  await page.getByLabel("Email me in the evening when I have notes to finish").check();
  await expect(page.getByRole("status").filter({ hasText: "Saved: you'll get the evening email." })).toBeVisible();

  // Every note type, checked on this screen size: chiropractic, physical therapy, acupuncture (massage above).
  if (process.env.E2E_BASE_URL) return;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  try {
    for (const [specialty, title] of [
      ["chiropractic", "Chiropractic"],
      ["physical_therapy", "Physical therapy"],
      ["acupuncture", "Acupuncture"],
    ] as const) {
      await db.query("UPDATE memberships SET specialty = $3 WHERE business_id = $1 AND user_id = $2", [businessId, ownerId, specialty]);
      const id = (await send("post", "/notes", { clientId: pat })).id as string;
      await page.goto(`/notes/${id}`);
      await expect(page.getByRole("heading", { level: 1, name: new RegExp(`SOAP note: ${title}`, "i") })).toBeVisible();
      for (const next of ["Next: Objective", "Next: Assessment", "Next: Plan", "Next: Session details"]) await page.getByRole("button", { name: next }).click();
      await expectAccessible(page, `${specialty} note, session details`);
      await narrowAndLarge(page);
    }
  } finally {
    await db.end();
  }
});

test("the evening notes email's own link turns it off, without signing in", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test database");
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const token = `e2e${Date.now()}abcdefghijklmnopqrstuvwxyz`;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  try {
    await db.query("UPDATE memberships SET notes_email = true, notes_email_token_hash = encode(sha256($3::bytea), 'hex') WHERE business_id = $1 AND user_id = $2", [businessId, me.user.id, token]);
  } finally {
    await db.end();
  }
  await page.context().clearCookies();
  await page.goto(`/notes-email-off#${token}`);
  await expect(page.getByRole("heading", { level: 1, name: "Notes to finish emails" })).toBeVisible();
  await expectAccessible(page, "notes email off");
  await narrowAndLarge(page);
  await page.getByRole("button", { name: "Turn off these emails" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Emails turned off" })).toBeFocused();
  await expectAccessible(page, "notes email off, done");
  // A link that isn't known.
  await page.goto("/notes-email-off#nottherightlinkatallnottherightlink");
  await page.reload();
  await page.getByRole("button", { name: "Turn off these emails" }).click();
  await expect(page.getByRole("alert")).toContainText("This link doesn't work");
  await expectAccessible(page, "notes email off, bad link");
});
