import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { FAKE_STRIPE_JS } from "./fake-stripe";
import { mailTo, massagePractice, uid } from "./helpers";
import { H, check, gym, sql } from "./workout-helpers";

/** Workouts, classes and memberships from the client portal (owner, 2026-12-23). Fake data only. */

const PLAN = { name: "Household", access: "unlimited", period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0, discountPercent: 0, family: "addon", addonCents: 2000, maxPeople: 3, taxable: false, online: true, classes: "free" };
const mailOn = { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "hands@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 };

async function ok(page: Page, method: "post" | "put", url: string, data: object) {
  const r = await page.request[method](url, { headers: H, data });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}

/** The client's own phone, signed in to the portal. */
async function portal(browser: Browser, info: TestInfo, slug: string, email: string) {
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  // Its own internet address, like a real phone: the limit on codes a minute counts by address, and tests run side by side.
  const part = () => 1 + Math.floor(Math.random() * 250);
  const address = `10.${part()}.${part()}.${part()}`;
  await context.route("**/api/**", (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": address } }));
  const m = await context.newPage();
  m.setDefaultTimeout(15_000);
  await m.route("https://js.stripe.com/v3/**", (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE_JS }));
  await m.goto(`/portal/${slug}`);
  const codes = () => mailTo(email).map((x) => /^Subject: (\d{6}) is your sign-in code/m.exec(x)?.[1]).filter(Boolean);
  const before = codes().length;
  await m.getByLabel("Email").fill(email);
  await m.getByRole("button", { name: "Email me a code" }).click();
  await expect(m.getByLabel("6-digit code")).toBeFocused();
  await expect.poll(() => codes().length, { timeout: 10_000 }).toBeGreaterThan(before);
  await m.getByLabel("6-digit code").fill(codes().at(-1)!);
  await m.getByRole("button", { name: "Sign in" }).click();
  await expect(m.getByRole("heading", { name: /^Hello, / })).toBeVisible();
  return { m, context };
}
const shot = async (m: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await m.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-${name}.png`, fullPage: true });
};

test("workouts in the client portal: what's next, one button with no second code, and one Sign out for both", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  const { base, email, clientId, businessId } = await gym(page);
  const slug = `pw-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [businessId, slug]);
  await ok(page, "put", `${base}/fitness`, { on: true });
  await ok(page, "post", `${base}/fitness/exercises/starter`, {});

  // Someone who can't use workouts sees nothing about them.
  const first = await portal(browser, info, slug, email);
  await expect(first.m.getByRole("heading", { name: "Receipts" })).toBeVisible();
  await first.m.waitForLoadState("networkidle");
  await expect(first.m.getByRole("heading", { name: "Workouts" })).toHaveCount(0);

  const me = (await (await page.request.get("/api/auth/me")).json()).user.id as string;
  await ok(page, "put", `${base}/fitness/clients/${clientId}/trainers`, { trainers: [me] });
  const list = (await (await page.request.get(`${base}/fitness`)).json()).exercises as Array<{ id: string; name: string }>;
  const id = (name: string) => list.find((e) => e.name === name)!.id;
  const item = (name: string) => ({ exerciseId: id(name), sets: 3, target: "10 reps", note: "" });
  await ok(page, "put", `${base}/fitness/people/${clientId}/plan`, { program: { name: "Legs twice", about: "", days: [{ name: "Day A", items: [item("Leg press")] }, { name: "Day B", items: [item("Leg curl"), item("Leg press")] }] } });
  await ok(page, "post", `${base}/fitness/people/${clientId}/sets`, { sets: [{ id: crypto.randomUUID(), exerciseId: id("Leg press"), at: new Date(Date.now() - 2 * 86400_000).toISOString(), set: { weight: 135, reps: 8 } }] });

  const { m } = first;
  await m.reload();
  const box = m.getByRole("region", { name: "Workouts" });
  await expect(box).toContainText("Next: Day B");
  await expect(box).toContainText("Legs twice, 2 exercises");
  await expect(box).toContainText(/Last workout: .+\. Leg press\./);
  await check(m, "portal with workouts");
  await shot(m, info, "portal-workouts");
  await box.getByRole("button", { name: "Open workouts" }).click();

  // Straight in, nothing about the person in the address, and nothing about them kept on the phone.
  await expect(m).toHaveURL(/\/workout\/[a-z0-9]+$/);
  await expect(m.getByRole("heading", { name: "Today: Day B" })).toBeVisible();
  await expect(m.getByLabel("6-digit code")).toHaveCount(0);
  await expect(m.getByText("Signed in as Jamie. You're signed in from your client portal, and signing out ends both.")).toBeVisible();
  await check(m, "workouts opened from the portal");
  await shot(m, info, "workouts-from-portal");
  const kept = await m.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(kept).not.toMatch(/Jamie|Legs twice/);

  // Back to the portal and in again.
  await m.getByRole("link", { name: "Leg curl", exact: true }).first().click();
  await expect(m.getByRole("heading", { level: 1, name: "Leg curl" })).toBeVisible();
  await m.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(m.getByRole("region", { name: "Workouts" })).toBeVisible();
  await m.getByRole("button", { name: "Open workouts" }).click();

  // Idle for 30 minutes: signed out of both, and told why.
  await expect(m.getByRole("heading", { name: "Today: Day B" })).toBeVisible();
  await sql("UPDATE portal_sessions SET last_seen_at = now() - interval '31 minutes' WHERE business_id = $1", [businessId]);
  await m.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(m.getByText(/You were signed out with your client portal/)).toBeVisible();
  await expect(m.getByRole("heading", { name: "Log your sets" })).toBeVisible();
  await check(m, "workouts after the portal signed out");

  await first.context.close();
  const again = await portal(browser, info, slug, email);
  await again.m.getByRole("button", { name: "Open workouts" }).click();
  // The portal has a Sign out button too: wait for the workouts page.
  await expect(again.m.getByRole("heading", { name: "Today: Day B" })).toBeVisible();
  await again.m.getByRole("button", { name: "Sign out" }).click();
  await expect(again.m.getByText("You're signed out on this phone.")).toBeVisible();
  await again.m.goto(`/portal/${slug}`);
  await expect(again.m.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await again.context.close();
});

test("classes and memberships from the client portal: details filled in, on their own records, and emailed", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe and the test mail server");
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const slug = `pc-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET public_base_url = $2, booking_slug = $3, portal_enabled = true, classes_online = true WHERE id = $1", [businessId, new URL(page.url()).origin, slug]);
  await ok(page, "put", `${base}/email/settings`, mailOn);
  await page.goto("/online-gifts");
  await page.getByLabel("Publishable key").fill("pk_test_e2e123");
  await page.getByLabel("Secret key").fill("sk_test_e2e");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Stripe is connected." })).toBeVisible();
  await ok(page, "post", `${base}/membership-plans`, PLAN);
  const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  await ok(page, "post", `${base}/classes`, { name: "Spin", description: "", instructorUserId: me.user.id, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 600, durationMinutes: 45, capacity: 5, dropinCents: 0, startsOn: day, endsOn: null });
  await ok(page, "post", `${base}/class-pack-types`, { name: "Five classes", classes: 5, priceCents: 5000, validDays: 90, online: true });
  const email = `rivera.pc.${uid()}@example.com`;
  await ok(page, "post", `${base}/clients`, { name: "Jamie Rivera", phone: "555-010-0101", email });
  await ok(page, "post", `${base}/clients`, { name: "Riley Rivera", phone: "555-010-0303", email });
  const names = async () => ((await (await page.request.get(`${base}/clients`)).json()).clients as Array<{ name: string; phone: string }>).map((c) => `${c.name} ${c.phone}`).sort();

  const { m, context } = await portal(browser, info, slug, email);
  await expect(m.getByRole("link", { name: "See memberships" })).toBeVisible();
  await check(m, "portal with classes and memberships");
  await shot(m, info, "portal-buttons");

  // A class: pick who it's for, change the phone number, and it's booked.
  await m.getByRole("link", { name: "Book a class" }).click();
  await expect(m).toHaveURL(new RegExp(`/book-class/${slug}$`));
  await m.getByRole("button", { name: /^Book Spin/ }).first().click();
  await m.getByRole("button", { name: "Book", exact: true }).click();
  await expect(m.getByRole("alert")).toContainText("Choose who it's for.");
  await m.getByRole("radiogroup", { name: "Who is this class for?" }).getByRole("radio", { name: "Riley Rivera" }).check();
  await expect(m.getByText(`Your confirmation is sent to ${email}.`)).toBeVisible();
  await expect(m.getByLabel("Your name")).toHaveCount(0);
  await expect(m.getByLabel("Phone (optional)")).toHaveValue("555-010-0303");
  await m.getByLabel("Phone (optional)").fill("555-010-0404");
  await expect(m.getByText("This becomes the phone number on your record.")).toBeVisible();
  await check(m, "class filled in from the portal");
  await shot(m, info, "portal-class");
  await m.getByRole("button", { name: "Book", exact: true }).click();
  await expect(m.getByRole("heading", { name: "You're booked" })).toBeFocused();
  await expect.poll(() => mailTo(email).filter((x) => /class/i.test(x)).length).toBeGreaterThan(0);
  expect(await names()).toEqual(["Jamie Rivera 555-010-0101", "Riley Rivera 555-010-0404"]);

  // A pack, by card. Signed out for being idle halfway: told so, the details stay, and it can go on.
  await m.reload();
  await m.getByRole("button", { name: "Buy Five classes" }).click();
  await m.getByRole("radiogroup", { name: "Who is this pack for?" }).getByRole("radio", { name: "Jamie Rivera" }).check();
  await m.getByLabel("Card number").fill("4242 4242 4242 4242");
  await check(m, "class pack filled in from the portal");
  await sql("UPDATE portal_sessions SET last_seen_at = now() - interval '31 minutes' WHERE business_id = $1", [businessId]);
  await m.getByRole("button", { name: "Pay $50.00" }).click();
  await expect(m.getByRole("alert")).toContainText("You were signed out of the client portal");
  await expect(m.getByLabel("Your name")).toHaveValue("Jamie Rivera");
  await expect(m.getByLabel("Email")).toHaveValue(email);
  await check(m, "signed out while buying a pack");
  await sql("UPDATE portal_sessions SET last_seen_at = now() WHERE business_id = $1", [businessId]);
  await m.reload();
  await m.getByRole("button", { name: "Buy Five classes" }).click();
  await m.getByRole("radio", { name: "Jamie Rivera" }).check();
  await m.getByLabel("Card number").fill("4242 4242 4242 4242");
  await m.getByRole("button", { name: "Pay $50.00" }).click();
  await expect(m.getByRole("heading", { name: "Your class pack is ready" })).toBeFocused();

  // A membership for both: Riley is added by name, from the portal.
  await m.getByRole("link", { name: "Back to your client portal" }).click();
  await m.getByRole("link", { name: "See memberships" }).click();
  await m.getByRole("radiogroup", { name: "Who's joining and paying?" }).getByRole("radio", { name: "Jamie Rivera" }).check();
  await expect(m.getByLabel("Your phone")).toHaveValue("555-010-0101");
  await m.getByRole("button", { name: "Add Riley Rivera" }).click();
  await expect(m.getByRole("group", { name: "Person 2" })).toContainText("Riley Rivera");
  await m.getByRole("checkbox", { name: /I agree to the membership terms/ }).check();
  await m.getByLabel("Type your full name to sign").fill("Jamie Rivera");
  await m.getByLabel("Card number").fill("4242 4242 4242 4242");
  await check(m, "membership filled in from the portal");
  await shot(m, info, "portal-join");
  await m.getByRole("button", { name: "Review" }).click();
  await m.getByRole("button", { name: "Pay $69.00 and join" }).click();
  await expect(m.getByRole("heading", { name: "Welcome! You're a member." })).toBeVisible();
  expect(await names()).toEqual(["Jamie Rivera 555-010-0101", "Riley Rivera 555-010-0404"]);

  // Now a member: told so, instead of paying twice.
  await m.reload();
  await m.getByRole("radio", { name: "Riley Rivera" }).check();
  await expect(m.getByText("Riley Rivera already has a membership here.")).toBeVisible();
  await check(m, "already a member");

  // Someone else on this phone: empty fields, like anyone.
  await m.getByRole("button", { name: "None of these" }).click();
  await expect(m.getByLabel("Your full name", { exact: true })).toHaveValue("");
  await context.close();
});

test("gift certificates and the membership from the client portal", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the stand-in Stripe and the test mail server");
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await massagePractice(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const slug = `pg-${info.project.name}-${uid()}`;
  await sql("UPDATE businesses SET public_base_url = $2, booking_slug = $3, portal_enabled = true, classes_online = true WHERE id = $1", [businessId, new URL(page.url()).origin, slug]);
  await ok(page, "put", `${base}/email/settings`, mailOn);
  await ok(page, "put", `${base}/stripe`, { publishableKey: "pk_test_e2e123", secretKey: "sk_test_e2e" });
  await ok(page, "put", `${base}/online-gifts`, { enabled: true, amountsCents: [5000, 10000], minCents: null, maxCents: null, services: false });
  const plan = (await ok(page, "post", `${base}/membership-plans`, PLAN)).id as string;
  const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  await ok(page, "post", `${base}/classes`, { name: "Spin", description: "", instructorUserId: me.user.id, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 600, durationMinutes: 45, capacity: 5, dropinCents: 0, startsOn: day, endsOn: null });
  const u = uid();
  const [email, rileys, pats] = [`jamie.pg.${u}@example.com`, `riley.pg.${u}@example.com`, `pat.pg.${u}@example.com`];
  const add = async (name: string, address: string) => (await ok(page, "post", `${base}/clients`, { name, phone: "555-010-0101", email: address })).id as string;
  const [jamie, riley] = [await add("Jamie Rivera", email), await add("Riley Rivera", rileys)];
  await ok(page, "post", `${base}/memberships`, { planId: plan, clientId: jamie, otherClientIds: [riley], agreed: true, signedName: "Jamie Rivera" });

  const { m, context } = await portal(browser, info, slug, email);
  const gifts = m.getByRole("region", { name: "Gift certificates" });
  await expect(gifts.getByRole("heading", { name: "Gifts you bought" })).toHaveCount(0);

  // The details are filled in; the From name is changed for this gift only.
  await gifts.getByRole("link", { name: "Buy a gift certificate" }).click();
  await expect(m).toHaveURL(new RegExp(`/gift/${slug}$`));
  await expect(m.getByLabel("Your name")).toHaveValue("Jamie Rivera");
  await expect(m.getByLabel("Your email")).toHaveValue(email);
  await m.getByRole("radio", { name: "$50.00" }).check();
  await m.getByLabel("Their name").fill("Pat Morgan");
  await m.getByLabel("Their email").fill(pats);
  await m.getByLabel("Your name").fill("Mom and Dad");
  await expect(m.getByText("Changed for this gift only. Your record stays the same.")).toBeVisible();
  await m.getByLabel("Card number").fill("4242 4242 4242 4242");
  await check(m, "gift certificate filled in from the portal");
  await shot(m, info, "portal-gift-buy");
  await m.getByRole("button", { name: "Review" }).click();
  await m.getByRole("button", { name: "Pay $50.00" }).click();
  await expect(m.getByRole("heading", { name: "Thank you! Your gift certificate is paid." })).toBeFocused();
  await expect.poll(() => mailTo(pats).length).toBe(1);
  await expect.poll(() => mailTo(email).filter((x) => /gift certificate receipt/i.test(x)).length).toBe(1);

  // Back in the portal: on the list and in the receipts, and it can be emailed again.
  await m.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(gifts).toContainText("$50.00 for Pat Morgan");
  await expect(gifts).toContainText(`Emailed to ${pats} on`);
  await expect(m.getByRole("region", { name: "Receipts" })).toContainText("Gift certificate (online)");
  await gifts.getByRole("button", { name: /^Send it again/ }).click();
  await expect(gifts.getByRole("status")).toContainText(`Emailed to ${pats}.`);
  await expect.poll(() => mailTo(pats).length).toBe(2);

  // The membership: a summary, and the whole page with no second code.
  const box = m.getByRole("region", { name: "Membership", exact: true });
  await expect(box).toContainText("Household: Active");
  await expect(box).toContainText("Covers Jamie Rivera and Riley Rivera");
  await expect(box).toContainText("Due now: $69.00");
  await check(m, "portal with a membership and gifts");
  await shot(m, info, "portal-membership");
  await box.getByRole("button", { name: "Open my membership" }).click();
  await expect(m.getByRole("heading", { level: 1, name: /^Your membership at / })).toBeVisible();
  await expect(m.getByRole("list", { name: "Check-in codes" }).getByRole("listitem")).toHaveCount(2);
  await expect(m.getByRole("link", { name: "Back to your client portal" })).toBeVisible();
  await check(m, "membership opened from the portal");

  // From the class page too.
  await m.getByRole("link", { name: "Back to your client portal" }).click();
  await m.getByRole("link", { name: "Book a class" }).click();
  await expect(m.getByText("You have a membership here. To use it for classes, book from your membership page.")).toBeVisible();
  await check(m, "class page for a member");
  await m.getByRole("button", { name: "Open my membership" }).click();
  await expect(m.getByRole("heading", { level: 1, name: /^Your membership at / })).toBeVisible();

  // Signed out of the portal: the membership page closes too, and says how to get back.
  await sql("UPDATE portal_sessions SET last_seen_at = now() - interval '31 minutes' WHERE business_id = $1", [businessId]);
  await m.reload();
  await expect(m.getByRole("alert")).toContainText("You were signed out of the client portal.");
  await check(m, "membership after the portal signed out");
  await m.getByRole("link", { name: "Back to your client portal" }).click();
  await expect(m.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await context.close();

  // Riley is on the plan but doesn't pay: the plan and their own code, and no payments.
  const second = await portal(browser, info, slug, rileys);
  const theirs = second.m.getByRole("region", { name: "Membership", exact: true });
  await expect(theirs).toContainText("Household: Active");
  await expect(theirs.getByRole("list", { name: "Check-in codes" }).getByRole("listitem")).toHaveCount(1);
  await expect(theirs).not.toContainText("$");
  await expect(theirs.getByRole("button")).toHaveCount(0);
  await check(second.m, "portal of someone on the plan");
  await shot(second.m, info, "portal-covered");

  // An adult on the plan books their own class: asked for a date of birth once, told a late fee goes to the payer, and emailed.
  await sql("UPDATE businesses SET class_late_action = 'fee', class_late_fee_cents = 1000 WHERE id = $1", [businessId]);
  await second.m.reload();
  const classes = second.m.getByRole("region", { name: "Classes with your membership" });
  await classes.getByRole("button", { name: "Save" }).click();
  await expect(classes.getByLabel("Your date of birth")).toBeFocused();
  await expect(classes.getByRole("alert")).toHaveText("Enter your date of birth.");
  await check(second.m, "asked for a date of birth");
  await shot(second.m, info, "portal-birth-date");
  await classes.getByLabel("Your date of birth").fill("1990-03-14");
  await classes.getByRole("button", { name: "Save" }).click();
  await expect(classes.getByText("Thank you. You can book your classes now.")).toBeVisible();
  await expect(classes).toContainText("costs $10.00, charged to the person who pays for the membership.");
  await classes.getByRole("button", { name: /^Book Spin/ }).first().click();
  await expect(classes.getByText("Booked. We emailed you about it.")).toBeVisible();
  await expect(classes.getByText("Thank you.")).toHaveCount(0);
  await expect(classes.getByRole("list", { name: "Classes coming up" }).getByRole("listitem")).toHaveCount(5);
  await classes.getByRole("button", { name: /^Show all \d+ classes$/ }).click();
  await expect(classes.getByRole("list", { name: "Classes coming up" }).getByRole("listitem").nth(5)).toBeVisible();
  await expect(classes.getByRole("list", { name: "Your classes" })).toContainText("Spin");
  const booked = () => mailTo(rileys).filter((x) => /^Subject: You're booked/m.test(x)).map((x) => x.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
  await expect.poll(() => booked().length).toBe(1);
  expect(booked()[0]).not.toContain("/member#");
  await check(second.m, "a class booked by someone on the plan");
  await shot(second.m, info, "portal-own-classes");

  // The class page points them back here, and the email opens only that class, where it can be cancelled.
  await second.m.getByRole("link", { name: "Book a class" }).click();
  await expect(second.m.getByRole("link", { name: "book from your client portal" })).toBeVisible();
  await second.m.goto(/https?:\/\/\S+\/class-booking#[A-Za-z0-9_-]+/.exec(booked()[0]!)![0]);
  await second.m.getByRole("button", { name: "Cancel my booking" }).click();
  await expect(second.m.getByText("Cancelled. We emailed you about it.")).toBeVisible();
  await expect(second.m.getByRole("link", { name: "Book another class in your client portal" })).toBeVisible();
  await check(second.m, "one class of someone on the plan");
  await expect.poll(() => mailTo(rileys).filter((x) => /^Subject: Your booking is cancelled/m.test(x)).length).toBe(1);
  await second.context.close();

  // The team sees the date on their page and can clear a wrong one.
  await page.goto(`/clients/${riley}`);
  const extras = page.getByRole("region", { name: "Birthday and referral" });
  await expect(extras).toContainText("March 14, 1990");
  await check(page, "client page with a date of birth");
  await extras.getByRole("button", { name: "Clear date of birth Riley Rivera gave" }).click();
  await expect(extras.getByRole("status")).toHaveText("Cleared. They'll be asked again in the client portal.");
  await expect(extras).not.toContainText("1990");
});
