import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe: the card token's name says what happens ("declined", "3ds", "debit").
type Obj = { id: string; status: string; amount?: number; client_secret: string; payment_method: string };
const objects = new Map<string, Obj>();
const byKey = new Map<string, unknown>();
const refunds: Array<{ form: URLSearchParams; key: string }> = [];
let stripeServer: Server;
let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  stripeServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.headers.authorization !== "Bearer sk_test_good") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
      const url = new URL(req.url!, "http://x");
      const key = (req.headers["idempotency-key"] as string | undefined) ?? "";
      const form = new URLSearchParams(body);
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const ct = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && ct) return send(200, { id: ct, payment_method_preview: { type: "card", card: { funding: ct.includes("debit") ? "debit" : "credit" } } });
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        refunds.push({ form, key });
        if (!byKey.has(key)) byKey.set(key, { id: `re_${refunds.length}`, status: "succeeded" });
        return send(200, byKey.get(key) as object);
      }
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        if (byKey.has(key)) return send(200, byKey.get(key) as object);
        const t = form.get("confirmation_token") ?? "";
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_${objects.size + 1}`;
        const o: Obj = { id, status: t.includes("3ds") ? "requires_action" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x`, payment_method: `pm_${t}` };
        objects.set(id, o);
        byKey.set(key, o);
        return send(200, o);
      }
      const got = url.pathname.match(/^\/v1\/payment_intents\/(\w+)$/)?.[1];
      if (req.method === "GET" && got && objects.has(got)) return send(200, objects.get(got)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "t" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  smtpPort = (smtp.server.address() as AddressInfo).port;
  ({ app, db } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`, PUBLIC_URL: "https://app.example.com" }));
});
afterAll(async () => {
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const text = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailsTo = (to: string) => inbox.filter((m) => m.to === to);
let n = 0;
const uniq = () => `${++n}-${Date.now() % 100000}`;

const PLAN = {
  name: "Unlimited", access: "unlimited", period: "month", priceCents: 5000, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
  discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, classes: "free",
};

async function setup(opts: { stripe?: boolean; hipaa?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, hipaa = $2 WHERE id = $1", [businessId, !!opts.hipaa]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const remoteAddress = `10.8.${n % 250}.${(++n % 250) + 1}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (url: string, payload?: object) => app.inject({ method: payload ? "POST" : "GET", url: `/api${url}`, remoteAddress, headers: payload ? H : {}, ...(payload ? { payload } : {}) });
  if (opts.stripe) expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const slug = `iron-oak-${uniq()}`;
  await db.query("UPDATE businesses SET booking_slug = $2 WHERE id = $1", [businessId, slug]);
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "Iron Oak Gym", fromAddress: `owner${uniq()}@example.com`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  const staffUser = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return { cookie: u.cookie, id: uid };
  };
  const client = async (name: string, email = "") => (await req("POST", "/clients", { name, ...(email ? { email } : {}) })).json().id as string;
  const plan = async (extra: object = {}) => {
    const r = await req("POST", "/membership-plans", { ...PLAN, ...extra });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  /** A member: the client, their membership and their member id. */
  const member = async (planId: string, name: string, email = `${name.split(" ")[0]!.toLowerCase()}${uniq()}@example.com`) => {
    const clientId = await client(name, email);
    const r = await req("POST", "/memberships", { planId, clientId, agreed: true, signedName: name });
    expect(r.statusCode).toBe(201);
    const accountId = r.json().id as string;
    const memberId = (await db.query<{ id: string }>("SELECT id FROM membership_members WHERE account_id = $1", [accountId])).rows[0]!.id;
    const url = (await req("GET", `/memberships/${accountId}/link`)).json().url as string;
    return { clientId, accountId, memberId, email, token: /\/member#([A-Za-z0-9_-]+)$/.exec(url)![1]! };
  };
  const day = plusDays(today(), 3);
  const CLASS = { name: "Spin", description: "Indoor cycling", instructorUserId: ownerId, roomId: null as string | null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 600, durationMinutes: 45, capacity: 2, dropinCents: 1500, startsOn: today(), endsOn: null };
  const makeClass = async (extra: object = {}) => {
    const r = await req("POST", "/classes", { ...CLASS, ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  return { cookie, businessId, ownerId, slug, req, pub, client, plan, member, staffUser, makeClass, day, CLASS };
}

describe("group classes: setting up", () => {
  it("only the owner makes classes; a class repeats weekly; neither the instructor nor the room can be double-booked", async () => {
    const t = await setup();
    const staff = await t.staffUser("staff");
    expect((await t.req("POST", "/classes", t.CLASS, staff.cookie)).statusCode).toBe(403);
    const room = (await t.req("POST", "/rooms", { name: "Studio A" })).json().id as string;
    const id = await t.makeClass({ roomId: room, weekdays: [1, 3] });
    const list = (await t.req("GET", "/classes")).json().classes;
    expect(list[0]).toMatchObject({ id, name: "Spin", room: "Studio A", when: "Mon, Wed · 10:00 AM · 45 min" });
    const sched = (await t.req("GET", `/class-schedule?from=${today()}&days=14`)).json().sessions;
    expect(sched.length).toBe(4);
    for (const s of sched) expect([1, 3]).toContain(new Date(`${s.date}T00:00:00Z`).getUTCDay());

    // The same instructor, or the same room, at an overlapping time: refused.
    const clash = await t.req("POST", "/classes", { ...t.CLASS, name: "Yoga", weekdays: [3], startMinute: 630, instructorUserId: staff.id, roomId: room });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().message).toMatch(/room has Spin/);
    expect((await t.req("POST", "/classes", { ...t.CLASS, name: "Yoga", weekdays: [3], startMinute: 630 })).json().message).toMatch(/instructor teaches Spin/);
    await t.makeClass({ name: "Yoga", weekdays: [3], startMinute: 630, instructorUserId: staff.id, roomId: null });

    // An appointment for the instructor at class time is refused, and so is a class over an appointment.
    const svc = (await t.req("POST", "/services", { name: "Personal training", durationMinutes: 60 })).json().id as string;
    const wed = sched.find((s: { date: string }) => new Date(`${s.date}T00:00:00Z`).getUTCDay() === 3).date as string;
    const jo = await t.client("Jo Park");
    const appt = await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: jo, serviceId: svc, date: wed, startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect(appt.statusCode).toBe(409);
    const later = plusDays(today(), 20);
    expect((await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: jo, serviceId: svc, date: later, startMinute: 900, durationMinutes: 60, allowOutsideHours: true })).statusCode).toBe(201);
    const over = await t.req("POST", "/classes", { ...t.CLASS, name: "Core", weekdays: [new Date(`${later}T00:00:00Z`).getUTCDay()], startMinute: 930 });
    expect(over.statusCode).toBe(409);
    expect(over.json().message).toMatch(/appointment/);
  });

  it("one date can get a substitute instructor or be moved; nobody booked means a class can be deleted", async () => {
    const t = await setup();
    const sub = await t.staffUser("staff");
    const id = await t.makeClass();
    expect((await t.req("PUT", `/class-sessions/${id}/${t.day}`, { instructorUserId: sub.id, roomId: null, startMinute: 660 })).statusCode).toBe(200);
    const roster = (await t.req("GET", `/class-sessions/${id}/${t.day}`)).json();
    expect(roster).toMatchObject({ instructorUserId: sub.id, startMinute: 660 });
    const s = (await t.req("GET", `/class-schedule?from=${t.day}&days=1`)).json().sessions[0];
    expect(s).toMatchObject({ changed: true, startMinute: 660 });
    // The owner is free at 10:00 that day now, and the substitute is not at 11:00.
    expect((await t.req("POST", "/classes", { ...t.CLASS, name: "Core", weekdays: [new Date(`${t.day}T00:00:00Z`).getUTCDay()], startMinute: 660, startsOn: t.day, endsOn: t.day, instructorUserId: sub.id })).statusCode).toBe(409);
    expect((await t.req("DELETE", `/classes/${id}`)).statusCode).toBe(200);
  });
});

describe("group classes: members", () => {
  it("members book from their page by the plan's rules; a full class takes a waitlist, and a cancel gives the spot to the next person, who is emailed", async () => {
    const t = await setup();
    const id = await t.makeClass({ capacity: 1 });
    const none = await t.member(await t.plan({ name: "Gym only", classes: "none" }), "Nat Lee");
    const free = await t.plan();
    const a = await t.member(free, "Avery Stone");
    const b = await t.member(free, "Blair Kim");

    const view = (await t.pub("/member/classes", { token: a.token })).json();
    expect(view).toMatchObject({ offered: true, included: true });
    expect(view.sessions.find((s: { date: string }) => s.date === t.day)).toMatchObject({ name: "Spin", spotsLeft: 1 });
    const refused = await t.pub("/member/classes/book", { token: none.token, memberId: none.memberId, classId: id, date: t.day });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/aren't part of this membership/);

    const booked = await t.pub("/member/classes/book", { token: a.token, memberId: a.memberId, classId: id, date: t.day });
    expect(booked.json()).toMatchObject({ status: "booked" });
    expect(mailsTo(a.email).some((m) => text(m.raw).includes("You're booked for the Spin class"))).toBe(true);
    expect((await t.pub("/member/classes/book", { token: a.token, memberId: a.memberId, classId: id, date: t.day })).statusCode).toBe(409);
    const full = await t.pub("/member/classes/book", { token: b.token, memberId: b.memberId, classId: id, date: t.day });
    expect(full.json()).toMatchObject({ error: "full" });
    expect((await t.pub("/member/classes/book", { token: b.token, memberId: b.memberId, classId: id, date: t.day, waitlist: true })).json().status).toBe("waitlist");

    expect((await t.pub("/member/classes/cancel", { token: a.token, bookingId: booked.json().id })).statusCode).toBe(200);
    const roster = (await t.req("GET", `/class-sessions/${id}/${t.day}`)).json();
    expect(roster.people.map((p: { name: string; status: string }) => [p.name, p.status])).toEqual([["Avery Stone", "cancelled"], ["Blair Kim", "booked"]]);
    expect(mailsTo(b.email).some((m) => text(m.raw).includes("a spot opened up in the Spin class"))).toBe(true);
  });

  it("the owner limits how far ahead and how many at once; classes that use a visit count against the month", async () => {
    const t = await setup();
    const id = await t.makeClass({ capacity: 10 });
    expect((await t.req("PUT", "/classes/settings", { cancelHours: 2, lateAction: "none", lateFeeCents: 0, daysAhead: 5, maxBooked: 2, online: false })).statusCode).toBe(200);
    const v = await t.member(await t.plan({ access: "visits", visitsPerMonth: 2, classes: "visit" }), "Val Cruz");
    const book = (d: string) => t.pub("/member/classes/book", { token: v.token, memberId: v.memberId, classId: id, date: d });
    expect((await book(plusDays(today(), 6))).json().message).toMatch(/up to 5 days ahead/);
    // Two visits a month: the second class in a month that already has two booked is refused (pick dates in one month).
    const month = today().slice(0, 7);
    const days = [1, 2, 3, 4, 5].map((d) => plusDays(today(), d)).filter((d) => d.startsWith(month));
    if (days.length >= 3) {
      expect((await book(days[0]!)).json().status).toBe("booked");
      expect((await book(days[1]!)).json().status).toBe("booked");
      const third = await book(days[2]!);
      expect(third.json().message).toMatch(/up to 2 classes booked|visits are used/);
    }
    // Two at once at most.
    const u = await t.member(await t.plan({ name: "All in" }), "Uma Roy");
    const ub = (d: string) => t.pub("/member/classes/book", { token: u.token, memberId: u.memberId, classId: id, date: d });
    expect((await ub(plusDays(today(), 1))).json().status).toBe("booked");
    expect((await ub(plusDays(today(), 2))).json().status).toBe("booked");
    expect((await ub(plusDays(today(), 3))).json().message).toMatch(/up to 2 classes booked/);
  });

  it("members can't cancel within the cutoff; staff can, as a late cancel with the owner's fee; check-in counts a visit; no-shows follow the rule", async () => {
    const t = await setup();
    const id = await t.makeClass({ capacity: 5 });
    expect((await t.req("PUT", "/classes/settings", { cancelHours: 72, lateAction: "fee", lateFeeCents: 1000, daysAhead: 14, maxBooked: 0, online: false })).statusCode).toBe(200);
    const visits = await t.plan({ access: "visits", visitsPerMonth: 8, classes: "visit" });
    const m = await t.member(visits, "Kim Fox");
    // Tomorrow's class is always within 72 hours, whatever the time of day.
    const bk = (await t.pub("/member/classes/book", { token: m.token, memberId: m.memberId, classId: id, date: plusDays(today(), 1) })).json();
    const tooLate = await t.pub("/member/classes/cancel", { token: m.token, bookingId: bk.id });
    expect(tooLate.statusCode).toBe(409);
    expect(tooLate.json().message).toMatch(/less than 72 hours/);
    expect((await t.req("POST", `/class-bookings/${bk.id}/late-cancel`, {})).json()).toMatchObject({ rule: "fee" });
    const charges = (await db.query("SELECT kind, cents, status FROM membership_charges WHERE account_id = $1 AND kind = 'class_fee'", [m.accountId])).rows;
    expect(charges).toEqual([{ kind: "class_fee", cents: 1000, status: "due" }]);
    // Undo takes the fee off.
    expect((await t.req("POST", `/class-bookings/${bk.id}/undo`, {})).statusCode).toBe(200);
    expect((await db.query("SELECT status FROM membership_charges WHERE account_id = $1 AND kind = 'class_fee'", [m.accountId])).rows[0].status).toBe("waived");

    // Attending a class counts one of the plan's visits; after class the rest are no-shows (here the rule uses a visit).
    const yesterday = plusDays(today(), -1);
    const started = await t.makeClass({ name: "Early", startMinute: 600, durationMinutes: 20, startsOn: yesterday, endsOn: yesterday, instructorUserId: (await t.staffUser("staff")).id });
    const x = await t.member(visits, "Lee Ash");
    await db.query("UPDATE businesses SET class_late_action = 'visit' WHERE id = $1", [t.businessId]);
    // Bookings made before the class started (members can't book a class that has begun).
    const sess = (await db.query<{ id: string }>("INSERT INTO class_sessions (business_id, class_id, class_date) VALUES ($1,$2,$3) RETURNING id", [t.businessId, started, yesterday])).rows[0]!.id;
    const mk = async (who: typeof x) => (await db.query<{ id: string }>(
      "INSERT INTO class_bookings (business_id, session_id, client_id, account_id, member_id, kind, status, uses_visit) VALUES ($1,$2,$3,$4,$5,'member','booked',true) RETURNING id",
      [t.businessId, sess, who.clientId, who.accountId, who.memberId],
    )).rows[0]!.id;
    const b1 = await mk(x);
    const b2 = await mk(m);
    expect((await t.req("POST", `/class-bookings/${b1}/attended`, {})).statusCode).toBe(200);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1 AND visit_date = $2", [x.memberId, yesterday])).rows[0].n).toBe(1);
    expect((await t.req("POST", `/class-sessions/${started}/${yesterday}/no-shows`, {})).json().count).toBe(1);
    expect((await db.query("SELECT status, checkin_id IS NOT NULL AS used FROM class_bookings WHERE id = $1", [b2])).rows[0]).toEqual({ status: "no_show", used: true });
    // Undoing the check-in gives the visit back.
    expect((await t.req("POST", `/class-bookings/${b1}/undo`, {})).statusCode).toBe(200);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1", [x.memberId])).rows[0].n).toBe(0);
  });
});

describe("group classes: drop-ins and the gym cancelling", () => {
  it("drop-ins book online and pay by card (with the surcharge); a cancel before the cutoff refunds them", async () => {
    const t = await setup({ stripe: true });
    const id = await t.makeClass();
    expect((await t.pub(`/classes/${t.slug}`)).statusCode).toBe(404);
    expect((await t.req("PUT", "/classes/settings", { cancelHours: 2, lateAction: "none", lateFeeCents: 0, daysAhead: 14, maxBooked: 0, online: true })).statusCode).toBe(200);
    await db.query("UPDATE businesses SET card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, plusDays(today(), -1)]);
    const page = (await t.pub(`/classes/${t.slug}`)).json();
    expect(page).toMatchObject({ cardPayments: true, publishableKey: "pk_test_abc123", feeBps: 300 });
    expect(page.sessions.find((s: { date: string }) => s.date === t.day)).toMatchObject({ name: "Spin", priceCents: 1500, spotsLeft: 2 });
    expect((await t.pub(`/classes/${t.slug}/quote`, { classId: id, confirmationTokenId: "ctoken_c1" })).json()).toMatchObject({ amountCents: 1500, feeCents: 45, totalCents: 1545 });

    const email = `drew${uniq()}@example.com`;
    const noCard = await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Drew Hall", email });
    expect(noCard.statusCode).toBe(400);
    const declined = (await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Drew Hall", email, confirmationTokenId: "ctoken_declined" })).json();
    expect(declined.status).toBe("failed");
    const paid = (await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Drew Hall", email, confirmationTokenId: "ctoken_c1" })).json();
    expect(paid.status).toBe("booked");
    expect(paid.link).toMatch(/\/class-booking#/);
    const sale = (await db.query("SELECT s.total_cents FROM class_bookings cb JOIN sales s ON s.id = cb.sale_id WHERE cb.business_id = $1", [t.businessId])).rows;
    expect(sale).toEqual([{ total_cents: 1545 }]);
    expect(mailsTo(email).some((m) => text(m.raw).includes("You're booked for the Spin class"))).toBe(true);

    // 3-D Secure: booked once the bank confirms.
    const email2 = `sky${uniq()}@example.com`;
    const act = (await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Sky Ono", email: email2, confirmationTokenId: "ctoken_3ds" })).json();
    expect(act.status).toBe("action");
    objects.get([...objects.values()].find((o) => o.status === "requires_action")!.id)!.status = "succeeded";
    expect((await t.pub(`/classes/${t.slug}/finish`, { bookingId: act.bookingId })).json().status).toBe("booked");
    // Now full: a third person can only wait.
    expect((await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Rae Lin", email: `rae${uniq()}@example.com`, confirmationTokenId: "ctoken_c2" })).json().error).toBe("full");

    const token = /#([A-Za-z0-9_-]+)$/.exec(paid.link)![1]!;
    expect((await t.pub("/class-booking/view", { token })).json()).toMatchObject({ className: "Spin", status: "booked", paidCents: 1545, canCancel: true });
    const before = refunds.length;
    expect((await t.pub("/class-booking/cancel", { token })).json()).toMatchObject({ ok: true, refundedCents: 1545 });
    expect(refunds.length).toBe(before + 1);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM sale_refunds r JOIN class_bookings cb ON cb.sale_id = r.sale_id WHERE cb.business_id = $1", [t.businessId])).rows[0].n).toBe(1);
  });

  it("without card payments drop-ins pay at the desk; when the gym cancels a date everyone is emailed, card payments are refunded and nothing is used up", async () => {
    const t = await setup({ stripe: true, hipaa: true });
    const id = await t.makeClass({ capacity: 3 });
    await t.req("PUT", "/classes/settings", { cancelHours: 2, lateAction: "visit", lateFeeCents: 0, daysAhead: 14, maxBooked: 0, online: true });
    const m = await t.member(await t.plan({ access: "visits", visitsPerMonth: 4, classes: "visit" }), "Ari Moss");
    expect((await t.pub("/member/classes/book", { token: m.token, memberId: m.memberId, classId: id, date: t.day })).json().status).toBe("booked");
    const cardEmail = `cy${uniq()}@example.com`;
    expect((await t.pub(`/classes/${t.slug}/book`, { classId: id, date: t.day, name: "Cy Dale", email: cardEmail, confirmationTokenId: "ctoken_c9" })).json().status).toBe("booked");
    // Staff add a walk-in, who pays at the desk.
    const walk = await t.client("Wren Paz", `wren${uniq()}@example.com`);
    expect((await t.req("POST", `/class-sessions/${id}/${t.day}/bookings`, { clientId: walk })).json()).toMatchObject({ status: "booked", kind: "dropin" });

    const r = (await t.req("POST", `/class-sessions/${id}/${t.day}/cancel`, {})).json();
    expect(r).toMatchObject({ ok: true, told: 3, refundFailed: 0 });
    const card = mailsTo(cardEmail).map((x) => text(x.raw)).find((x) => x.includes("had to cancel"))!;
    expect(card).toContain("refunded to your card");
    // Where HIPAA applies, the email doesn't name the class.
    expect(card).not.toContain("Spin");
    expect(mailsTo(m.email).some((x) => text(x.raw).includes("Nothing was used up or charged"))).toBe(true);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1", [m.memberId])).rows[0].n).toBe(0);
    const roster = (await t.req("GET", `/class-sessions/${id}/${t.day}`)).json();
    expect(roster.cancelled).toBe(true);
    expect(roster.people.every((p: { status: string }) => p.status === "gym_cancelled")).toBe(true);
    expect(roster.people.find((p: { pay: string }) => p.pay === "card").refunded).toBe(true);
    // Members and the public page no longer offer it.
    expect((await t.pub(`/classes/${t.slug}`)).json().sessions.some((s: { date: string }) => s.date === t.day)).toBe(false);
    // The owner can bring the date back.
    expect((await t.req("POST", `/class-sessions/${id}/${t.day}/restore`, {})).statusCode).toBe(200);
    expect((await t.pub(`/classes/${t.slug}`)).json().sessions.some((s: { date: string }) => s.date === t.day)).toBe(true);
  });

  it("staff move people to another class: the client is emailed, the spot goes to the waitlist, payments stay, and plan rules and full classes are respected", async () => {
    const t = await setup({ stripe: true });
    await t.req("PUT", "/classes/settings", { cancelHours: 2, lateAction: "none", lateFeeCents: 0, daysAhead: 10, maxBooked: 0, online: true });
    const spin = await t.makeClass({ capacity: 1 });
    const yoga = await t.makeClass({ name: "Yoga", startMinute: 700, capacity: 2, dropinCents: 2000 });
    const free = await t.plan();
    const a = await t.member(free, "Avery Stone");
    const b = await t.member(free, "Blair Kim");
    const book = async (who: typeof a, classId: string, waitlist = false) => (await t.pub("/member/classes/book", { token: who.token, memberId: who.memberId, classId, date: t.day, waitlist })).json().id as string;
    const mine = await book(a, spin);
    await book(b, spin, true);
    const move = (id: string, body: object, c?: string) => t.req("POST", `/class-bookings/${id}/move`, body, c);

    // Beyond how far ahead members can book: refused unless staff say so.
    const far = await move(mine, { classId: yoga, date: plusDays(today(), 12) });
    expect(far.json()).toMatchObject({ error: "not_allowed" });
    expect((await move(mine, { classId: spin, date: t.day })).json().error).toBe("same_class");

    const moved = await move(mine, { classId: yoga, date: t.day });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json()).toMatchObject({ ok: true, gaveSpot: 1, keptPrice: false, email: { emailed: true } });
    const mail = mailsTo(a.email).map((m) => text(m.raw)).find((m) => m.includes("You're now booked for the Yoga class"))!;
    expect(mail).toContain("This replaces the Spin class");
    expect(mailsTo(b.email).some((m) => text(m.raw).includes("a spot opened up in the Spin class"))).toBe(true);
    const names = async (id: string) => (await t.req("GET", `/class-sessions/${id}/${t.day}`)).json().people.map((p: { name: string; status: string }) => [p.name, p.status]);
    expect(await names(spin)).toEqual([["Blair Kim", "booked"]]);
    expect(await names(yoga)).toEqual([["Avery Stone", "booked"]]);
    // Spin is full again: nobody can be moved into it.
    expect((await move(mine, { classId: spin, date: t.day })).json().error).toBe("full");

    // A drop-in who paid by card keeps the payment; unchecked, no email goes and the answer says so.
    const next = plusDays(t.day, 1);
    const cardEmail = `cy${uniq()}@example.com`;
    expect((await t.pub(`/classes/${t.slug}/book`, { classId: spin, date: next, name: "Cy Dale", email: cardEmail, confirmationTokenId: "ctoken_m1" })).json().status).toBe("booked");
    const card = (await db.query<{ id: string }>("SELECT id FROM class_bookings WHERE business_id = $1 AND pay = 'card'", [t.businessId])).rows[0]!.id;
    const before = refunds.length;
    const sent = mailsTo(cardEmail).length;
    expect((await move(card, { classId: yoga, date: next, emailClient: false })).json()).toMatchObject({ keptPrice: true, email: { emailed: false, reason: "unchecked" } });
    expect(refunds.length).toBe(before);
    expect(mailsTo(cardEmail).length).toBe(sent);
    expect((await db.query("SELECT price_cents, pay, sale_id IS NOT NULL AS paid FROM class_bookings WHERE id = $1", [card])).rows[0]).toEqual({ price_cents: 1500, pay: "card", paid: true });

    // One who pays at the desk pays the new class's price. No email address: the answer says so.
    const walk = await t.client("Wren Paz");
    const added = (await t.req("POST", `/class-sessions/${spin}/${next}/bookings`, { clientId: walk })).json();
    expect(added.email).toEqual({ emailed: false, reason: "no_email" });
    expect((await move(added.id, { classId: yoga, date: next })).json().email).toEqual({ emailed: false, reason: "no_email" });
    expect((await db.query("SELECT price_cents, pay FROM class_bookings WHERE id = $1", [added.id])).rows[0]).toEqual({ price_cents: 2000, pay: "desk" });

    // Staff cancelling one person's booking emails them too.
    expect((await t.req("POST", `/class-bookings/${mine}/cancel`, {})).json().email).toEqual({ emailed: true, to: "client" });
    expect(mailsTo(a.email).some((m) => text(m.raw).includes("Your booking for the Yoga class") && text(m.raw).includes("is cancelled"))).toBe(true);
    expect((await move(mine, { classId: spin, date: next })).json().error).toBe("not_booked");
    // People who can't sell can't move anyone; another business's booking isn't found.
    expect((await move(card, { classId: spin, date: t.day }, (await t.staffUser("bookkeeper")).cookie)).statusCode).toBe(403);
    expect((await (await setup()).req("POST", `/class-bookings/${card}/move`, { classId: spin, date: t.day })).statusCode).toBe(404);
  });

  it("a class can't drop a date people are booked on; audit events hold ids only", async () => {
    const t = await setup();
    const id = await t.makeClass({ weekdays: [new Date(`${plusDays(today(), 3)}T00:00:00Z`).getUTCDay()] });
    const m = await t.member(await t.plan(), "Bo Grant");
    expect((await t.pub("/member/classes/book", { token: m.token, memberId: m.memberId, classId: id, date: t.day })).json().status).toBe("booked");
    const other = (new Date(`${t.day}T00:00:00Z`).getUTCDay() + 1) % 7;
    const change = await t.req("PUT", `/classes/${id}`, { ...t.CLASS, weekdays: [other] });
    expect(change.statusCode).toBe(409);
    expect(change.json().message).toMatch(/Cancel that date first/);
    expect((await t.req("DELETE", `/classes/${id}`)).statusCode).toBe(409);
    const audit = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'class.%'", [t.businessId])).rows.map((r) => r.m ?? "").join(" ");
    expect(audit).not.toContain("Bo Grant");
  });
});

describe("group classes: merging client records", () => {
  it("moves class bookings to the kept client; when both were booked into the same date, the kept booking stays", async () => {
    const t = await setup();
    const id = await t.makeClass({ capacity: 5 });
    const keep = await t.client("Lee Park");
    const dup = await t.client("Lee Park");
    const book = async (clientId: string, date: string) => {
      const r = await t.req("POST", `/class-sessions/${id}/${date}/bookings`, { clientId, asDropin: true });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().id as string;
    };
    const both = plusDays(today(), 2);
    const kept = await book(keep, both);
    const clash = await book(dup, both);
    const onlyDup = await book(dup, plusDays(today(), 4));
    const r = await t.req("POST", `/clients/${keep}/merge`, { duplicateId: dup });
    expect(r.statusCode, r.body).toBe(200);
    const rows = (await db.query<{ id: string; client_id: string; status: string }>("SELECT id, client_id, status FROM class_bookings WHERE id = ANY($1)", [[kept, clash, onlyDup]])).rows;
    const by = Object.fromEntries(rows.map((x) => [x.id, x]));
    expect(by[kept]).toMatchObject({ client_id: keep, status: "booked" });
    expect(by[clash]).toMatchObject({ client_id: keep, status: "cancelled" });
    expect(by[onlyDup]).toMatchObject({ client_id: keep, status: "booked" });
  });
});
