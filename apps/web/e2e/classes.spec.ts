import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, mailTo, massagePractice, uid } from "./helpers";

// Fake data only. A gym with one weekly class, a member who books it from their page, and a drop-in who joins the waitlist online.

/** A plan that includes classes and a member on it, through the API; returns the member page's token. */
async function seedMember(page: Page): Promise<string> {
  const url = await page.evaluate(async () => {
    const me = await (await fetch("/api/auth/me")).json();
    const b = me.businesses[0].id;
    const call = (method: string, url: string, body?: object) =>
      fetch(`/api/businesses/${b}${url}`, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) => r.json());
    const plan = await call("POST", "/membership-plans", {
      name: "Unlimited", access: "unlimited", period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
      discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, online: false, classes: "free",
    });
    const client = await call("POST", "/clients", { name: "Jamie Rivera" });
    const account = await call("POST", "/memberships", { planId: plan.id, clientId: client.id, agreed: true, signedName: "Jamie Rivera" });
    return (await call("GET", `/memberships/${account.id}/link`)).url as string;
  });
  return /#([A-Za-z0-9_-]+)$/.exec(url)![1]!;
}

const sideways = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });

async function fitsNarrow(page: Page) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(before);
}

/** Tomorrow in Chicago (the practice's time zone), as YYYY-MM-DD: a late class tomorrow is never inside the cancel cutoff. */
const tomorrow = () => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
};

test("group classes: the owner sets up a class and rules, a member books it, a drop-in joins the waitlist online, staff check people in", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const slug = `gym-${uid()}`;
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query("UPDATE businesses SET public_base_url = $2, booking_slug = $3 WHERE id = $1", [me.businesses[0].id, new URL(page.url()).origin, slug]);
  await db.end();
  const token = await seedMember(page);

  // The owner adds a class that runs every day, with room for one person.
  await page.goto("/modules");
  await page.getByRole("checkbox", { name: /^Group classes/ }).check();
  await page.getByRole("button", { name: "Save tools" }).click();
  await expect(page.getByText("Your tools were saved.")).toBeVisible();
  await page.goto("/more");
  await page.getByRole("link", { name: /Group classes/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Group classes" })).toBeVisible();
  await page.getByRole("link", { name: "Classes and rules" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Classes and rules" })).toBeVisible();
  await page.getByRole("button", { name: "Add a class", exact: true }).click();
  await page.getByLabel("Class name").fill("Spin");
  for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByLabel("Start time").fill("23:00");
  await page.getByLabel("Length in minutes").fill("45");
  await page.getByLabel("Most people").fill("1");
  await page.getByLabel("Drop-in price").fill("15");
  await page.getByLabel("First date").fill(tomorrow());
  await expectAccessible(page, "new class form");
  await page.getByRole("button", { name: "Save class" }).click();
  await expect(page.getByRole("list", { name: "Classes" })).toContainText("Spin");

  // Booking rules: the public page for drop-ins.
  const rules = page.getByRole("region", { name: "Booking rules" });
  await rules.getByRole("checkbox", { name: /Public class page for drop-ins/ }).check();
  await rules.getByRole("button", { name: "Save rules" }).click();
  await expect(rules.getByRole("link", { name: new RegExp(`/book-class/${slug}`) })).toBeVisible();
  await expectAccessible(page, "classes and rules");
  await fitsNarrow(page);

  // The member books the first class from their own page.
  const phone = await browser.newContext({ ...info.project.use });
  const member = await phone.newPage();
  await member.goto(`/member#${token}`);
  const mine = member.getByRole("region", { name: "Classes" });
  await mine.getByRole("button", { name: /^Book Spin/ }).first().click();
  await expect(mine.getByRole("list", { name: "Your classes" })).toContainText("Spin");
  await expectAccessible(member, "member booked a class");
  await fitsNarrow(member);

  // A drop-in finds that class full and joins the waitlist (nothing is charged).
  const dropin = await phone.newPage();
  await dropin.goto(`/book-class/${slug}`);
  await expect(dropin.getByRole("heading", { level: 1, name: /Classes at/ })).toBeVisible();
  await expectAccessible(dropin, "public class page");
  await fitsNarrow(dropin);
  await dropin.getByRole("button", { name: /^Join the waitlist Spin/ }).first().click();
  await dropin.getByLabel("Your name").fill("Riley Park");
  await dropin.getByLabel("Email").fill(`riley${uid()}@example.com`);
  await expectAccessible(dropin, "drop-in booking form");
  await dropin.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(dropin.getByRole("heading", { name: "You're on the waitlist" })).toBeVisible();
  await expectAccessible(dropin, "drop-in on the waitlist");

  // Their own link: see it, then leave the waitlist.
  await dropin.getByRole("link", { name: "See or cancel your booking" }).click();
  await expect(dropin.getByRole("region", { name: /Spin/ })).toContainText("Waitlist");
  await expectAccessible(dropin, "drop-in's booking");
  await fitsNarrow(dropin);
  await dropin.getByRole("button", { name: "Leave the waitlist" }).click();
  await expect(dropin.getByRole("status").filter({ hasText: "Cancelled." })).toBeVisible();

  // Another day has room: booked, with Add to calendar there and on their own link.
  await dropin.goto(`/book-class/${slug}`);
  await dropin.getByRole("button", { name: /^Book Spin/ }).first().click();
  await dropin.getByLabel("Your name").fill("Riley Park");
  await dropin.getByLabel("Email").fill(`riley${uid()}@example.com`);
  await dropin.getByRole("button", { name: "Book", exact: true }).click();
  await expect(dropin.getByRole("link", { name: "Apple or Outlook calendar" })).toHaveAttribute("download", "class.ics");
  await expect(dropin.getByRole("link", { name: "Google Calendar (opens Google)" })).toHaveAttribute("href", /^https:\/\/calendar\.google\.com\/(?!.*Spin)/);
  await expectAccessible(dropin, "drop-in booked");
  await fitsNarrow(dropin);
  await dropin.getByRole("link", { name: "See or cancel your booking" }).click();
  await expect(dropin.getByRole("link", { name: "Apple or Outlook calendar" })).toBeVisible();
  await expectAccessible(dropin, "drop-in's booked class");
  await phone.close();

  // Staff: the week's schedule, then the class's roster, and check the member in.
  await page.goto("/classes");
  await expect(page.getByRole("link", { name: /Spin/ }).first()).toContainText("1 of 1 booked");
  await expectAccessible(page, "class schedule");
  await fitsNarrow(page);
  await page.getByRole("link", { name: /Spin/ }).first().click();
  const booked = page.getByRole("list", { name: "Booked" });
  await expect(booked).toContainText("Jamie Rivera");
  await expectAccessible(page, "class roster");
  await fitsNarrow(page);
  await booked.getByRole("button", { name: "Check in Jamie Rivera" }).click();
  await expect(booked).toContainText("Checked in");
  await expectAccessible(page, "class roster after check-in");
});

test("moving someone to another class: pick a class with room, the client is emailed and staff are told it went", async ({ page }) => {
  await massagePractice(page);
  const email = `morgan${uid()}@example.com`;
  const day = tomorrow();
  const spin = await page.evaluate(
    async ({ email, day }) => {
      const me = await (await fetch("/api/auth/me")).json();
      const call = (method: string, url: string, body: object) =>
        fetch(`/api/businesses/${me.businesses[0].id}${url}`, { method, headers: { "content-type": "application/json", "x-sas-request": "1" }, body: JSON.stringify(body) }).then((r) => r.json());
      await call("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "hands@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
      const base = { description: "", instructorUserId: me.user.id, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], durationMinutes: 45, capacity: 5, dropinCents: 0, startsOn: day, endsOn: null };
      const spin = await call("POST", "/classes", { ...base, name: "Spin", startMinute: 1200 });
      await call("POST", "/classes", { ...base, name: "Yoga", startMinute: 1300 });
      const client = await call("POST", "/clients", { name: "Morgan Hill", email });
      await call("POST", `/class-sessions/${spin.id}/${day}/bookings`, { clientId: client.id });
      return spin.id as string;
    },
    { email, day },
  );
  await page.goto(`/classes/${spin}/${day}`);
  await expect(page.getByRole("checkbox", { name: /Email the client/ })).toBeChecked();
  await page.getByRole("button", { name: "Move Morgan Hill" }).click();
  const panel = page.getByRole("region", { name: "Move Morgan Hill" });
  const yoga = panel.getByRole("option", { name: /Yoga/ }).first();
  await expect(yoga).toBeAttached();
  await panel.getByLabel("Move to").selectOption((await yoga.getAttribute("value"))!);
  await expectAccessible(page, "move to another class");
  await fitsNarrow(page);
  await panel.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Morgan Hill is moved to Yoga" })).toContainText("The client was emailed.");
  await expect(page.getByText("Nobody yet.")).toBeVisible();
  await expect.poll(() => mailTo(email).some((m) => m.includes("Your class was moved"))).toBe(true);
  await expectAccessible(page, "after moving someone");
});
