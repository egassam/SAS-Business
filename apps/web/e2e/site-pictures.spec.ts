import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { clientPhone, plusDays, turnOnTwoStep, uid } from "./helpers";
import { H } from "./workout-helpers";

/**
 * Not a test: takes the app pictures for nosasbusiness.com's business type pages, with made-up people.
 *   SITE_PICTURES=/some/folder npx playwright test site-pictures --project=phone
 * then turn them into apps/site/public/screens/*.webp (see apps/site/README.md).
 */
const DIR = process.env.SITE_PICTURES;
test.skip(!DIR, "Only when making the website's pictures.");
test.use({ deviceScaleFactor: 2, viewport: { width: 412, height: 760 } });

const snap = async (page: Page, name: string, find?: string) => {
  mkdirSync(DIR!, { recursive: true });
  if (find) await page.getByText(find, { exact: true }).first().evaluate((e) => ((e as HTMLElement).style.scrollMarginTop = "10px", e.scrollIntoView({ block: "start", behavior: "instant" })));
  else await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${DIR}/${name}.png` });
};
const PEOPLE = ["Jordan Lee", "Priya Shah", "Sam Ortiz", "Alex Kim", "Taylor Brooks", "Morgan Diaz"];

async function business(page: Page, kind: RegExp, name: string, health = false) {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  const email = `pics${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Morgan");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill(name);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: kind }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  if (health) {
    await turnOnTwoStep(page, email);
    await page.getByRole("link", { name: "Go to your dashboard" }).click();
  }
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
  const me = await (await page.request.get("/api/auth/me")).json();
  const base = `/api/businesses/${me.businesses[0].id}`;
  const api = async (method: string, url: string, data?: object) => {
    const r = await page.request.fetch(`${base}${url}`, { method, headers: H, ...(data ? { data } : {}) });
    if (!r.ok()) throw new Error(`${method} ${url}: ${await r.text()}`);
    return r.json().catch(() => ({}));
  };
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  // A Tuesday ahead, so the day looks like a usual one.
  const tuesday = plusDays(today, ((2 - new Date(`${today}T12:00:00Z`).getUTCDay() + 7) % 7) || 7);
  const staff = me.user.id as string;
  const client = async (n: string) => (await api("POST", "/clients", { name: n, email: `${n.split(" ")[0]!.toLowerCase()}${uid()}@example.com` })).id as string;
  const service = async (n: string, durationMinutes: number, dollars: number) => (await api("POST", "/services", { name: n, durationMinutes, priceCents: dollars * 100 })).id as string;
  const book = async (clientId: string, serviceId: string, date: string, startMinute: number, durationMinutes: number) =>
    (await api("POST", "/appointments", { staffUserId: staff, clientId, serviceId, date, startMinute, durationMinutes, allowOutsideHours: true, emailClient: false })).id as string;
  /** A full day of visits, one after another. */
  const day = async (list: Array<[string, number, number]>, start = 540) => {
    let at = start;
    const ids: string[] = [];
    for (const [i, [n, minutes, dollars]] of list.entries()) {
      await book(await client(PEOPLE[i]!), await service(n, minutes, dollars), tuesday, at, minutes);
      at += minutes + (i === 1 ? 60 : 15);
    }
    return ids;
  };
  const dayView = () => page.goto(`/schedule?date=${tuesday}&view=day`).then(() => expect(page.getByText(PEOPLE[0]!).first()).toBeVisible());
  const products = async (list: Array<[string, number]>) => {
    for (const [n, cents] of list) await api("POST", "/products", { name: n, priceCents: cents, taxable: false });
  };
  const sell = async (clientId: string | null, lines: Array<[string, number]>, method = "cash") =>
    api("POST", "/sales", { clientId, lines: lines.map(([n, cents]) => ({ kind: "product", name: n, unitCents: cents, quantity: 1, taxable: false })), payments: [{ method, amountCents: lines.reduce((a, [, c]) => a + c, 0) }] });
  const invoice = async (who: string, what: string, dollars: number, daysAgo: number, paid = 0) => {
    const id = (await api("POST", "/invoices", { clientId: await client(who), invoiceDate: plusDays(today, -daysAgo), termsDays: 15, lines: [{ description: what, quantityHundredths: 100, unitCents: dollars * 100 }] })).id as string;
    await api("POST", `/invoices/${id}/send`, { how: "mark" });
    if (paid) await api("POST", `/invoices/${id}/payments`, { method: "check", amountCents: paid * 100, paidDate: today });
  };
  /** Some people booked in next week's classes. */
  const fillClasses = async (ids: string[]) => {
    const { classes } = (await api("GET", "/classes")) as { classes: Array<{ id: string; weekdays: number[] }> };
    for (const [i, c] of classes.entries())
      for (const d of [7, 8]) {
        const date = plusDays(today, d);
        if (!c.weekdays.includes(new Date(`${date}T12:00:00Z`).getUTCDay())) continue;
        for (const clientId of ids.slice(0, 6 - ((i + d) % 4))) await api("POST", `/class-sessions/${c.id}/${date}/bookings`, { clientId, asDropin: true, emailClient: false });
      }
  };
  return { api, fillClasses, client, service, book, day, dayView, products, sell, invoice, today, tuesday, staff };
}

test("medical", async ({ page }) => {
  const b = await business(page, /^Physical therapy/, "Fairview PT", true);
  await b.day([["New patient evaluation", 60, 150], ["Follow-up visit", 45, 95], ["Therapeutic exercise", 45, 90], ["Follow-up visit, long", 60, 110], ["Re-evaluation", 45, 120]]);
  await b.dayView();
  await snap(page, "medical-schedule", "Go to date");
  await page.goto("/clients");
  await page.getByRole("link", { name: /Jordan Lee/ }).click();
  await page.getByRole("button", { name: /new note|Write a note|New SOAP/i }).or(page.getByRole("link", { name: /new note|Write a note|New SOAP/i })).first().click();
  await expect(page.getByRole("button", { name: "One part at a time" })).toBeVisible();
  const got = page.getByRole("button", { name: "Got it" });
  if (await got.isVisible()) await got.click();
  const boxes = page.getByRole("main").getByRole("textbox");
  await boxes.nth(0).fill("Knee pain going down stairs, 4 out of 10. Better since the last visit.");
  await boxes.nth(0).evaluate((e) => (e as HTMLElement).blur());
  await boxes.nth(0).evaluate((e) => ((e as HTMLElement).style.scrollMarginTop = "150px", e.scrollIntoView({ block: "start", behavior: "instant" })));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${DIR}/medical-note.png` });
});

test("massage", async ({ page, browser }, info) => {
  const b = await business(page, /^Massage therapy/, "Willow Massage", true);
  await b.day([["60-minute massage", 60, 90], ["90-minute deep tissue", 90, 130], ["Sports massage", 60, 100], ["Prenatal massage", 60, 95]]);
  await b.dayView();
  await snap(page, "massage-schedule", "Go to date");
  const id = await b.client("Riley Chen");
  const token = (await b.api("POST", `/clients/${id}/intake/requests`, { kinds: ["health_history"], mode: "link" })).token as string;
  const m = await clientPhone(browser, info);
  await m.setViewportSize({ width: 412, height: 760 });
  await m.goto(`/intake#${token}`);
  const map = m.getByRole("group", { name: "Show us where (optional)" });
  await map.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 20));
  await m.waitForTimeout(400);
  // Two sore spots: the shoulder on the front, the low back on the back.
  await m.touchscreen.tap(66, 340);
  await m.touchscreen.tap(285, 380);
  await m.waitForTimeout(400);
  await m.screenshot({ path: `${DIR}/massage-form.png` });
  await m.context().close();
});

test("wellness", async ({ page }) => {
  const b = await business(page, /^Gym or fitness center/, "Iron Oak Gym", true);
  const plan = async (name: string, dollars: number, extra = {}) => (await b.api("POST", "/membership-plans", { name, access: "unlimited", period: "month", priceCents: dollars * 100, classes: "free", ...extra })).id as string;
  const plans = [await plan("Monthly unlimited", 49), await plan("Twice a week", 35, { access: "visits", visitsPerMonth: 8, classes: "visit" }), await plan("Student", 29)];
  const members: string[] = [];
  for (const [i, n] of PEOPLE.entries()) {
    const clientId = await b.client(n);
    members.push(clientId);
    await b.api("POST", "/memberships", { planId: plans[i % 3], clientId, agreed: true, signedName: n });
    const { dues } = (await b.api("GET", `/clients/${clientId}/membership`)) as { dues: Array<{ id: string; cents: number; taxable: boolean }> };
    await b.api("POST", "/sales", { clientId, lines: dues.map((d) => ({ kind: "membership", name: "Membership", unitCents: d.cents, quantity: 1, taxable: d.taxable, membershipChargeId: d.id })), payments: [{ method: "check", amountCents: dues.reduce((a, d) => a + d.cents, 0) }] });
  }
  await page.goto("/memberships");
  await expect(page.getByText("Jordan Lee").first()).toBeVisible();
  await snap(page, "fitness-members", "Jordan Lee");
  for (const [name, startMinute, weekdays] of [["Spin", 390, [1, 3, 5]], ["Strength basics", 540, [2, 4]], ["Lunch HIIT", 725, [1, 2, 3, 4, 5]], ["Evening yoga", 1080, [2, 4]]] as const)
    await b.api("POST", "/classes", { name, instructorUserId: b.staff, weekdays, startMinute, durationMinutes: 45, capacity: 16, dropinCents: 1500, startsOn: b.today });
  await b.fillClasses(members);
  await page.goto("/classes");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page.getByText("Lunch HIIT").first()).toBeVisible();
  await snap(page, "fitness-classes", "Next week");
});

test("studio", async ({ page }) => {
  const b = await business(page, /^Martial arts studio/, "River City Karate");
  for (const [name, startMinute, weekdays] of [["Little Dragons", 960, [1, 2, 3, 4, 5]], ["Kids karate", 1020, [1, 2, 3, 4, 5]], ["Adult beginners", 1080, [1, 2, 3, 4, 5]], ["Sparring", 1150, [2, 4]]] as const)
    await b.api("POST", "/classes", { name, instructorUserId: b.staff, weekdays, startMinute, durationMinutes: 45, capacity: 18, dropinCents: 1500, startsOn: b.today });
  await b.fillClasses(await Promise.all(PEOPLE.map((n) => b.client(n))));
  await page.goto("/classes");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page.getByText("Kids karate").first()).toBeVisible();
  await snap(page, "studio-classes", "Next week");
  await b.api("POST", "/levels", { starter: "belts" });
  await page.goto("/levels");
  await expect(page.getByText("White belt").first()).toBeVisible();
  await snap(page, "studio-levels");
});

test("lessons", async ({ page }) => {
  const b = await business(page, /^Music lessons/, "Maple Street Music");
  const piano = await b.service("Piano lesson", 45, 40);
  const guitar = await b.service("Guitar lesson", 45, 40);
  const mia = await b.client("Mia Shah");
  const leo = await b.client("Leo Brooks");
  const a = await b.book(mia, piano, plusDays(b.today, -2), 960, 45);
  const c = await b.book(leo, guitar, plusDays(b.today, -3), 1020, 45);
  await b.book(await b.client("Ava Diaz"), piano, plusDays(b.today, -4), 960, 45);
  await b.api("POST", "/lessons/attendance", { appointmentId: a, date: plusDays(b.today, -2), attendance: "came" });
  await b.api("POST", "/lessons/attendance", { appointmentId: c, date: plusDays(b.today, -3), attendance: "missed", missedChoice: "makeup" });
  await page.goto("/lessons");
  await expect(page.getByText("Mia Shah").first()).toBeVisible();
  await snap(page, "lessons-list");
  await page.goto(`/lessons/${a}/${plusDays(b.today, -2)}`);
  await page.getByLabel("What we covered").fill("C major scale, hands together. First half of the spring recital piece.");
  await page.getByLabel("Homework or practice").fill("Play the scale 5 times a day, slowly. Bars 1 to 8 with the metronome at 60.");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await snap(page, "lessons-note", "Lesson note");
});

test("beauty", async ({ page, browser }, info) => {
  const b = await business(page, /^Lashes and brows/, "Golden Hour Lashes");
  const id = await b.client("Priya Shah");
  await b.book(id, await b.service("Classic lash set", 90, 120), b.tuesday, 600, 90);
  await page.goto(`/schedule?date=${b.tuesday}&view=day`);
  await page.getByRole("button", { name: /Priya Shah/ }).click();
  await expect(page.getByRole("dialog", { name: "Priya Shah" })).toContainText("No patch test on record.");
  await snap(page, "beauty-visit");
  const token = (await b.api("POST", `/clients/${id}/intake/requests`, { kinds: ["beauty"], mode: "link" })).token as string;
  const m = await clientPhone(browser, info);
  await m.setViewportSize({ width: 412, height: 760 });
  await m.goto(`/intake#${token}`);
  await m.getByRole("checkbox", { name: "Lash glue or other adhesives" }).check();
  await m.evaluate(() => (document.activeElement as HTMLElement).blur());
  await m.evaluate(() => window.scrollTo(0, 0));
  await m.waitForTimeout(400);
  await m.screenshot({ path: `${DIR}/beauty-form.png` });
  await m.context().close();
});

test("salon", async ({ page, browser }, info) => {
  const b = await business(page, /^Hair salon/, "Marlow Hair Co.");
  await b.day([["Haircut and style", 60, 55], ["Full color", 120, 140], ["Kids cut", 30, 25], ["Balayage", 120, 185]]);
  await b.dayView();
  await snap(page, "salon-schedule", "Go to date");
  const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 540, endMinute: 1080 }));
  await b.api("PUT", `/staff/${b.staff}/hours`, { hours }).catch(() => undefined);
  const slug = `marlow-${uid()}`;
  await b.api("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 60, noticeHours: 0, bufferMinutes: 0 });
  const m = await clientPhone(browser, info);
  await m.setViewportSize({ width: 412, height: 760 });
  await m.goto(`/book/${slug}`);
  await expect(m.getByText("Full color").first()).toBeVisible();
  await m.waitForTimeout(400);
  await m.screenshot({ path: `${DIR}/salon-booking.png` });
  await m.context().close();
});

test("restaurant and retail", async ({ page }) => {
  const b = await business(page, /^Café, bakery or coffee shop/, "Corner Street Café");
  await b.products([["Latte", 475], ["Drip coffee", 300], ["Blueberry muffin", 350], ["Breakfast burrito", 850], ["Iced tea", 325], ["Cinnamon roll", 425], ["Turkey sandwich", 1050], ["Cookie", 250]]);
  await page.goto("/quick-sale");
  await page.getByRole("button", { name: /^(Add )?Latte/ }).first().click();
  await page.getByRole("button", { name: /^(Add )?Cinnamon roll/ }).first().click();
  await snap(page, "restaurant-quick-sale");
  for (const s of [[["Latte", 475], ["Cookie", 250]], [["Breakfast burrito", 850]], [["Drip coffee", 300], ["Blueberry muffin", 350]], [["Turkey sandwich", 1050], ["Iced tea", 325]], [["Cinnamon roll", 425]]] as Array<Array<[string, number]>>) await b.sell(null, s);
  await page.goto("/sales");
  await expect(page.getByText(/\$13\.75/).first()).toBeVisible();
  await snap(page, "restaurant-sales");
});

test("retail", async ({ page }) => {
  const b = await business(page, /^Store or boutique/, "Fern and Thread");
  await b.products([["Linen shirt", 4800], ["Soy candle", 1800], ["Canvas tote", 2400], ["Greeting card", 500], ["Knit scarf", 3200], ["Ceramic mug", 2200], ["Gift wrap", 400], ["Earrings", 2800]]);
  await page.goto("/quick-sale");
  await page.getByRole("button", { name: /^(Add )?Soy candle/ }).first().click();
  await page.getByRole("button", { name: /^(Add )?Canvas tote/ }).first().click();
  await snap(page, "retail-quick-sale");
  for (const s of [[["Linen shirt", 4800], ["Greeting card", 500]], [["Soy candle", 1800], ["Soy candle", 1800]], [["Knit scarf", 3200]], [["Ceramic mug", 2200], ["Gift wrap", 400]], [["Earrings", 2800]], [["Canvas tote", 2400]]] as Array<Array<[string, number]>>) await b.sell(null, s, "check");
  await page.goto("/accounting");
  await page.getByRole("link", { name: /Sales by service and product/ }).click();
  await expect(page.getByText("Soy candle").first()).toBeVisible();
  await snap(page, "retail-report", "Items sold");
});

test("services", async ({ page }) => {
  const b = await business(page, /^House or office cleaning/, "Bright Cleaning");
  await b.day([["Weekly house cleaning", 120, 140], ["Office cleaning", 90, 180], ["Move-out cleaning", 180, 320]], 480);
  await b.dayView();
  await snap(page, "services-schedule", "Go to date");
  await b.invoice("Lakeside Dental", "Office cleaning, November", 720, 30, 720);
  await b.invoice("Harper Family", "Weekly house cleaning, 4 visits", 560, 20);
  await b.invoice("Oak and Main Realty", "Move-out cleaning, 2 homes", 640, 6);
  await b.invoice("Riverside Yoga", "Studio cleaning, December", 380, 3, 380);
  await page.goto("/invoices");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Lakeside Dental").first()).toBeVisible();
  await snap(page, "services-invoices", "All");
});

test("software", async ({ page }) => {
  const b = await business(page, /^Software company/, "Tidepool Apps");
  await b.invoice("Northwind Studio", "Team plan, one year", 1200, 25, 1200);
  await b.invoice("Harbor Coaching", "Setup and training", 450, 12, 450);
  await b.invoice("Summit Outfitters", "Custom report", 800, 5);
  await page.goto("/invoices");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Northwind Studio").first()).toBeVisible();
  await snap(page, "software-invoices", "All");
  await page.goto("/accounting");
  await page.getByRole("link", { name: /Profit and loss/ }).first().click();
  await expect(page.getByText(/Profit|profit/).first()).toBeVisible();
  await page.waitForTimeout(800);
  await snap(page, "software-accounting");
});
