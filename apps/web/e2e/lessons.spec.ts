import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { clientPhone, mailTo, plusDays, uid } from "./helpers";
import { H, check, signIn, sql } from "./workout-helpers";

/** Tutoring and music lessons (owner, 2026-12-24): a parent with students, attendance, lesson notes and make-ups. Fake data only. */

async function musicTeacher(page: Page) {
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Teacher");
  await page.getByLabel("Email").fill(`music${uid()}@example.com`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Fake Music School");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /^Music/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const mail = await page.request.put(`${base}/email/settings`, {
    headers: H,
    data: { host: "127.0.0.1", port: 2526, secure: false, user: "owner@example.com", password: "test-password", fromName: "Fake Music School", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 },
  });
  expect(mail.ok(), await mail.text()).toBe(true);
  return { businessId, base };
}
const snap = async (page: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-lesson-${name}.png`, fullPage: true });
};

test("a parent's child has lessons: booked, marked, noted, missed and made up, and the parent sees it", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(200_000);
  page.setDefaultTimeout(15_000);
  page.on("dialog", (d) => d.accept());
  const { businessId, base } = await musicTeacher(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // A lesson is known by its name.
  await page.goto("/services");
  await page.getByLabel("Service name").fill("30-minute piano lesson");
  await expect(page.getByRole("checkbox", { name: /This is a lesson/ })).toBeChecked();
  await page.getByLabel("Length in minutes").fill("30");
  await page.getByLabel("Price in dollars (optional)").fill("40");
  await check(page, "services with the lesson box");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByText("30-minute piano lesson was added.")).toBeVisible();
  await expect(page.getByText(/\$40\.00.* · lesson/)).toBeVisible();

  // Booked in the app for a new parent's child: the parent gets the email.
  const email = `dana${uid()}@example.com`;
  await page.goto("/schedule/new");
  await page.getByLabel("New client's name").fill("Dana Rivera");
  await page.getByLabel("Email (optional)").fill(email);
  await page.getByLabel("Student's name (optional)").fill("Mia Rivera");
  await page.getByLabel("Service", { exact: true }).selectOption({ label: "30-minute piano lesson" });
  await page.getByLabel("Date", { exact: true }).fill(plusDays(today, 3));
  await page.getByLabel("Start time").fill("10:00");
  await check(page, "new appointment for a student");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(email).filter((m) => /Hi Dana/.test(m) && /Mia's appointment/.test(m)).length).toBe(1);

  // Yesterday's and today's lessons.
  const clients = (await (await page.request.get(`${base}/clients`)).json()).clients as Array<{ id: string; name: string }>;
  const mia = clients.find((c) => c.name === "Mia Rivera")!.id;
  const dana = clients.find((c) => c.name === "Dana Rivera")!.id;
  const service = (await (await page.request.get(`${base}/services`)).json()).services[0].id as string;
  const staff = (await (await page.request.get(`${base}/staff`)).json()).staff[0].id as string;
  const yesterday = plusDays(today, -1);
  const book = async (date: string, startMinute: number) => {
    const r = await page.request.post(`${base}/appointments`, { headers: H, data: { staffUserId: staff, clientId: mia, serviceId: service, date, startMinute, durationMinutes: 30, allowOutsideHours: true, emailClient: false } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()).id as string;
  };
  await book(yesterday, 600);
  const second = await book(today, 0);

  // On the schedule: missed asks what happens, each time.
  await page.goto(`/schedule?date=${yesterday}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – 10:30 AM\s*Mia Rivera/ }).click();
  let dialog = page.getByRole("dialog", { name: "Mia Rivera" });
  await expect(dialog.getByRole("button", { name: "Write SOAP note" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Mark as no-show" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Missed", exact: true }).click();
  await dialog.getByRole("button", { name: "Save missed lesson" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Choose what happens with the missed lesson.");
  await dialog.getByRole("radio", { name: /make-up/i }).check();
  await check(page, "a missed lesson on the schedule");
  await snap(page, info, "missed");
  await dialog.getByRole("button", { name: "Save missed lesson" }).click();
  await expect(page.getByRole("status").filter({ hasText: "You owe Mia a make-up lesson." })).toBeVisible();

  // The next lesson waits on the Lessons page. It's the make-up, with a note.
  await page.goto("/more");
  await page.getByRole("region", { name: "Tutoring and lessons" }).getByRole("link", { name: /^Lessons/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Lessons" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Mia Rivera/ })).toContainText("1 make-up owed");
  await check(page, "lessons");
  await snap(page, info, "list");
  await page.goto(`/lessons/${second}/${today}`);
  await expect(page.getByRole("heading", { level: 1, name: "Mia Rivera" })).toBeVisible();
  await page.getByRole("button", { name: "This is a make-up lesson" }).click();
  await expect(page.getByRole("region", { name: "Make-up lesson" })).toContainText("this one is paid like any lesson");
  await page.getByRole("button", { name: "Came", exact: true }).click();
  await expect(page.getByText("Saved: Mia came.")).toBeVisible();
  await page.getByLabel("What we covered").fill("Scales in C and G");
  await page.getByLabel("Homework or practice").fill("Page 12, ten minutes a day");
  await page.getByRole("textbox", { name: "Private note" }).fill("Shy today, start with a duet");
  await expect(page.getByRole("checkbox", { name: /Share with the family/ })).toBeChecked();
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Saved. It shows in the client portal.")).toBeVisible();
  await check(page, "a lesson's note");
  await snap(page, info, "note");

  // The student's lessons, and their page: whose child they are.
  await page.getByRole("link", { name: "All of Mia's lessons" }).click();
  const record = page.getByRole("region", { name: "Lessons", exact: true });
  await expect(record).toContainText("Shy today, start with a duet");
  await expect(record).toContainText("made up");
  await check(page, "a student's lessons");
  await page.goto(`/clients/${mia}`);
  await expect(page.getByRole("region", { name: "Parent", exact: true })).toContainText("Dana gets the emails about Mia's lessons.");
  await check(page, "a student's client page");
  await page.goto(`/clients/${dana}`);
  const students = page.getByRole("region", { name: "Students", exact: true });
  await expect(students.getByRole("link", { name: "Mia Rivera" })).toBeVisible();
  await students.getByRole("button", { name: "Add another student" }).click();
  await students.getByRole("button", { name: "Save student" }).click();
  await expect(students).toContainText("Enter the name.");
  await students.getByLabel("Student's name").fill("Leo Rivera");
  await check(page, "adding a student");
  await students.getByRole("button", { name: "Save student" }).click();
  await expect(students).toContainText("Leo Rivera added.");
  await snap(page, info, "family");

  // The parent's portal: what to practice, never the private note.
  const slug = `music-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET booking_slug = $2, portal_enabled = true, booking_enabled = true WHERE id = $1", [businessId, slug]);
  const m = await clientPhone(browser, info);
  await m.goto(`/portal/${slug}`);
  await signIn(m, email);
  const mine = m.getByRole("region", { name: "Lessons", exact: true });
  await expect(mine).toContainText("Page 12, ten minutes a day");
  await mine.getByText(/^Earlier lessons/).click();
  await expect(mine).toContainText(/missed/i);
  await expect(m.getByText("Shy today")).toHaveCount(0);
  await check(m, "portal with lessons");
  await snap(m, info, "portal");
  await m.context().close();

  // Online, someone new books for their child.
  const hours = await page.request.put(`${base}/staff/${staff}/hours`, { headers: H, data: { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) } });
  expect(hours.ok(), await hours.text()).toBe(true);
  const riley = `riley${uid()}@example.com`;
  const w = await clientPhone(browser, info);
  await w.goto(`/book/${slug}`);
  await w.getByRole("radio", { name: /30-minute piano lesson/ }).check();
  await w.getByLabel("Or pick another date").fill(plusDays(today, 4));
  await w.getByRole("radio", { name: "9:00 AM", exact: true }).check();
  await w.getByLabel("Your name").fill("Riley Booker");
  await w.getByLabel("Email").fill(riley);
  await w.getByLabel("Phone").fill("555-010-7777");
  await w.getByLabel("Student's name (optional)").fill("Sam Booker");
  await w.getByRole("checkbox", { name: "I agree to the cancellation policy." }).check();
  await check(w, "booking for a child");
  await w.getByRole("button", { name: /^Book 30-minute piano lesson on/ }).click();
  await expect(w.getByRole("heading", { name: "You're booked!" })).toBeVisible();
  await expect.poll(() => mailTo(riley).filter((x) => /Hi Riley/.test(x) && /Sam's appointment/.test(x)).length).toBe(1);
  await w.context().close();
  await page.goto(`/schedule?date=${plusDays(today, 4)}&view=day`);
  await expect(page.getByRole("button", { name: /9:00 AM – 9:30 AM\s*Sam Booker/ })).toBeVisible();
});
