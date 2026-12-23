import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { expirePacks, sendClassReminders, sendPackNotices, syncAllPackUses } from "../src/class-packs.js";
import { booksCheck } from "../src/routes/accounting.js";
import { H, lastPortalCode, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe: the card token's name says what happens ("declined", "3ds", "debit").
type Obj = { id: string; status: string; amount?: number; client_secret: string; payment_method: string };
const objects = new Map<string, Obj>();
const byKey = new Map<string, unknown>();
const refunds: Array<{ form: URLSearchParams; key: string }> = [];
let stripeServer: Server;
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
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
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`, PUBLIC_URL: "https://app.example.com" }));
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

const tokenIn = (raw: string) => /class-pack#([A-Za-z0-9_-]+)/.exec(text(raw))?.[1] ?? null;
const PACK = { name: "5 classes", classes: 5, priceCents: 6000, validDays: 60, online: true, active: true };
const SETTINGS = { cancelHours: 2, lateAction: "none", lateFeeCents: 0, daysAhead: 14, maxBooked: 0, online: false };

/** Moves a booking's class date into the past (a class that already happened). */
async function happened(bookingId: string, daysAgo: number) {
  await db.query("UPDATE class_sessions SET class_date = $2 WHERE id = (SELECT session_id FROM class_bookings WHERE id = $1)", [bookingId, plusDays(today(), -daysAgo)]);
}
const packOf = async (packId: string) => (await db.query("SELECT * FROM class_packs WHERE id = $1", [packId])).rows[0];
const useSales = async (packId: string) =>
  (await db.query("SELECT s.sale_date, s.total_cents FROM class_bookings cb JOIN sales s ON s.id = cb.use_sale_id WHERE cb.pack_id = $1 ORDER BY s.sale_date", [packId])).rows;
const booksAgree = async (businessId: string) => (await booksCheck(db, crypto, businessId, plusDays(today(), -30), today())).ok;

describe("class packs: setting up and buying", () => {
  it("the owner makes packs; they're sold online by card (with the surcharge) and emailed with a private link; the books owe the classes", async () => {
    const t = await setup({ stripe: true });
    const staff = await t.staffUser("staff");
    expect((await t.req("POST", "/class-pack-types", PACK, staff.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", "/class-pack-types", { ...PACK, classes: 0 })).statusCode).toBe(400);
    const typeId = (await t.req("POST", "/class-pack-types", PACK)).json().id as string;
    await t.req("POST", "/class-pack-types", { ...PACK, name: "Desk 10", classes: 10, priceCents: 10000, validDays: null, online: false });
    const types = (await t.req("GET", "/class-pack-types", undefined, staff.cookie)).json();
    expect(types.types).toHaveLength(2);
    expect(types.canManage).toBe(false);

    expect((await t.req("PUT", "/classes/settings", { ...SETTINGS, online: true, reminderHours: 12 })).statusCode).toBe(200);
    expect((await t.req("GET", "/classes/settings")).json().reminderHours).toBe(12);
    await db.query("UPDATE businesses SET card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, plusDays(today(), -1)]);
    const page = (await t.pub(`/classes/${t.slug}`)).json();
    expect(page.packs).toEqual([{ id: typeId, name: "5 classes", classes: 5, priceCents: 6000, validDays: 60 }]);
    expect((await t.pub(`/classes/${t.slug}/pack/quote`, { typeId, confirmationTokenId: "ctoken_c1" })).json()).toMatchObject({ amountCents: 6000, feeCents: 180, totalCents: 6180 });

    const email = `jo${uniq()}@example.com`;
    const who = { typeId, name: "Jo Park", email };
    expect((await t.pub(`/classes/${t.slug}/pack/buy`, { ...who, confirmationTokenId: "ctoken_declined" })).json().status).toBe("failed");
    const paid = (await t.pub(`/classes/${t.slug}/pack/buy`, { ...who, confirmationTokenId: "ctoken_c1" })).json();
    expect(paid.status).toBe("active");
    expect(paid.link).toMatch(/\/class-pack#/);
    const p = (await db.query("SELECT * FROM class_packs WHERE business_id = $1 AND status = 'active'", [t.businessId])).rows[0];
    expect(p).toMatchObject({ classes: 5, price_cents: 6000, fee_cents: 180, expires_on: plusDays(today(), 59), pay: "card" });
    const lines = (await db.query("SELECT kind, unit_cents FROM sale_lines WHERE sale_id = $1 ORDER BY position", [p.sale_id])).rows;
    expect(lines).toEqual([{ kind: "package", unit_cents: 6000 }, { kind: "surcharge", unit_cents: 180 }]);
    expect((await db.query("SELECT method, amount_cents FROM sale_payments WHERE sale_id = $1", [p.sale_id])).rows).toEqual([{ method: "card_online", amount_cents: 6180 }]);
    const mail = mailsTo(email).find((m) => text(m.raw).includes("Your 5 classes class pack has 5 classes"));
    expect(mail).toBeTruthy();
    expect(tokenIn(mail!.raw)).toBe(/#(.+)$/.exec(paid.link)![1]);

    // 3-D Secure: active once the bank confirms (and only once).
    const act = (await t.pub(`/classes/${t.slug}/pack/buy`, { ...who, confirmationTokenId: "ctoken_3ds" })).json();
    expect(act.status).toBe("action");
    objects.get([...objects.values()].find((o) => o.status === "requires_action")!.id)!.status = "succeeded";
    expect((await t.pub(`/classes/${t.slug}/pack/finish`, { packId: act.packId })).json().status).toBe("active");
    expect((await t.pub(`/classes/${t.slug}/pack/finish`, { packId: act.packId })).json().status).toBe("active");
    expect((await db.query("SELECT COUNT(*)::int AS n FROM class_packs WHERE business_id = $1 AND sale_id IS NOT NULL", [t.businessId])).rows[0].n).toBe(2);

    // Not sold online: can't be bought on the page.
    const desk = types.types.find((x: { name: string }) => x.name === "Desk 10").id;
    expect((await t.pub(`/classes/${t.slug}/pack/buy`, { ...who, typeId: desk, confirmationTokenId: "ctoken_c1" })).statusCode).toBe(404);

    const owed = (await t.req("GET", `/reports/owed?from=${today()}&to=${today()}`)).json();
    expect(owed.summary).toContainEqual({ label: "Unused class packs", cents: 12000 });
    expect(owed.tables[0].rows.find((r: { cells: unknown[] }) => r.cells[0] === "Class packs").cells).toEqual(["Class packs", 12000, 0, 0, 0]);
    expect(owed.tables[0].rows.find((r: { cells: unknown[] }) => r.cells[0] === "Packages").cells[1]).toBe(0);
    expect(await booksAgree(t.businessId)).toBe(true);
  });
});

describe("class packs: the pack's page", () => {
  it("books any class from the pack; cancelling before the cutoff gives the class back; full classes take a waitlist; the pack's limits hold", async () => {
    const t = await setup();
    const classId = await t.makeClass({ capacity: 1 });
    expect((await t.req("PUT", "/classes/settings", SETTINGS)).statusCode).toBe(200);
    const email = `ana${uniq()}@example.com`;
    const clientId = await t.client("Ana Cole", email);
    const typeId = (await t.req("POST", "/class-pack-types", { ...PACK, name: "Three", classes: 3, priceCents: 3000, validDays: 30 })).json().id as string;
    const sold = await t.req("POST", "/class-packs", { clientId, typeId, method: "cash" });
    expect(sold.statusCode).toBe(201);
    expect(sold.json().emailed).toBe(true);
    const token = tokenIn(mailsTo(email).at(-1)!.raw)!;
    const view = (await t.pub("/class-pack/view", { token })).json();
    expect(view).toMatchObject({ name: "Three", classes: 3, left: 3, status: "active" });
    expect(view.sessions.some((s: { date: string }) => s.date === t.day)).toBe(true);

    expect((await t.pub("/class-pack/book", { token, classId, date: t.day })).json()).toMatchObject({ status: "booked", left: 2 });
    expect((await t.pub("/class-pack/book", { token, classId, date: t.day })).json().error).toBe("already_booked");
    const second = (await t.pub("/class-pack/book", { token, classId, date: plusDays(t.day, 1) })).json();
    expect(second.left).toBe(1);
    await sendPackNotices(db, crypto, "https://app.example.com");
    expect(mailsTo(email).some((m) => text(m.raw).includes("You have 1 class left in your Three class pack"))).toBe(true);

    // Someone else has the only spot: the pack holder can wait.
    const other = await t.client("Bo Reed");
    expect((await t.req("POST", `/class-sessions/${classId}/${plusDays(t.day, 2)}/bookings`, { clientId: other })).json().kind).toBe("dropin");
    expect((await t.pub("/class-pack/book", { token, classId, date: plusDays(t.day, 2) })).json().error).toBe("full");
    expect((await t.pub("/class-pack/book", { token, classId, date: plusDays(t.day, 2), waitlist: true })).json()).toMatchObject({ status: "waitlist", left: 0 });
    expect((await t.pub("/class-pack/book", { token, classId, date: plusDays(t.day, 3) })).json().error).toBe("pack_empty");

    // Cancelling before the cutoff gives the class back.
    expect((await t.pub("/class-pack/cancel", { token, bookingId: second.id })).json()).toMatchObject({ ok: true, left: 1 });
    // Not after the pack's last day.
    await db.query("UPDATE class_packs SET expires_on = $2 WHERE client_id = $1", [clientId, t.day]);
    expect((await t.pub("/class-pack/book", { token, classId, date: plusDays(t.day, 3) })).json().error).toBe("pack_expired");
    // Within the cutoff it can't be cancelled online.
    await db.query("UPDATE businesses SET class_cancel_hours = 72 WHERE id = $1", [t.businessId]);
    const soon = (await t.pub("/class-pack/book", { token, classId, date: plusDays(today(), 1) })).json();
    expect(soon.status).toBe("booked");
    const late = await t.pub("/class-pack/cancel", { token, bookingId: soon.id });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe("past_cutoff");
    expect((await t.pub("/class-pack/view", { token: "x".repeat(43) })).statusCode).toBe(404);

    const roster = (await t.req("GET", `/class-sessions/${classId}/${t.day}`)).json();
    expect(roster.people[0]).toMatchObject({ kind: "dropin", pay: "pack", fromPack: true });
  });
});

describe("class packs: in the books", () => {
  it("each class used is income on its date; a late cancel or no-show uses one unless waived; the owner or an admin refunds the unused classes", async () => {
    const t = await setup();
    const classId = await t.makeClass({ capacity: 5 });
    expect((await t.req("PUT", "/classes/settings", SETTINGS)).statusCode).toBe(200);
    const clientId = await t.client("Cy Moss", `cy${uniq()}@example.com`);
    const typeId = (await t.req("POST", "/class-pack-types", { ...PACK, name: "Four", classes: 4, priceCents: 10000, validDays: null })).json().id as string;
    const packId = (await t.req("POST", "/class-packs", { clientId, typeId, method: "venmo" })).json().id as string;
    const book = async (d: string, extra: object = {}) => (await t.req("POST", `/class-sessions/${classId}/${d}/bookings`, { clientId, ...extra })).json();
    const b1 = await book(t.day);
    expect(b1.kind).toBe("pack");
    // Staff can still take a drop-in payment instead.
    const desk = await book(plusDays(t.day, 1), { asDropin: true });
    expect(desk.kind).toBe("dropin");
    await t.req("POST", `/class-bookings/${desk.id}/cancel`, {});
    const b2 = await book(plusDays(t.day, 1));
    const b3 = await book(plusDays(t.day, 2));
    expect([b2.kind, b3.kind]).toEqual(["pack", "pack"]);

    await happened(b1.id, 1);
    await happened(b2.id, 2);
    await syncAllPackUses(db, crypto);
    expect(await useSales(packId)).toEqual([
      { sale_date: plusDays(today(), -2), total_cents: 2500 },
      { sale_date: plusDays(today(), -1), total_cents: 2500 },
    ]);
    // A late cancel uses the class (in the books once its date comes); a waived no-show gives it back.
    expect((await t.req("POST", `/class-bookings/${b3.id}/late-cancel`, {})).statusCode).toBe(200);
    await happened(b3.id, 3);
    await syncAllPackUses(db, crypto);
    expect(await useSales(packId)).toHaveLength(3);
    expect((await t.req("POST", `/class-bookings/${b2.id}/no-show`, { waive: true })).statusCode).toBe(200);
    expect(await useSales(packId)).toHaveLength(2);
    expect((await t.req("POST", `/class-bookings/${b2.id}/undo`, {})).statusCode).toBe(200);
    expect(await useSales(packId)).toHaveLength(3);
    expect(await booksAgree(t.businessId)).toBe(true);

    // Refund: not staff; the owner hands back the unused class (the upcoming one is cancelled first).
    const b4 = await book(plusDays(t.day, 4));
    const staff = await t.staffUser("staff");
    expect((await t.req("POST", `/class-packs/${packId}/refund`, { method: "cash" }, staff.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", `/class-packs/${packId}/refund`, {})).statusCode).toBe(400);
    expect((await t.req("POST", `/class-packs/${packId}/refund`, { method: "cash" })).json()).toMatchObject({ ok: true, classes: 1, refundedCents: 2500 });
    expect((await db.query("SELECT status FROM class_bookings WHERE id = $1", [b4.id])).rows[0].status).toBe("cancelled");
    expect(await packOf(packId)).toMatchObject({ status: "closed", refunded_classes: 1, refund_cents: 2500 });
    expect((await t.req("POST", `/class-packs/${packId}/refund`, { method: "cash" })).json().error).toBe("pack_closed");
    const list = (await t.req("GET", `/class-packs?clientId=${clientId}`)).json();
    expect(list.packs[0]).toMatchObject({ status: "closed", used: 3, refundedClasses: 1 });
    expect(await booksAgree(t.businessId)).toBe(true);
  });

  it("a card pack is refunded through Stripe; classes not used by the expiry date are kept", async () => {
    const t = await setup({ stripe: true });
    const classId = await t.makeClass({ capacity: 5 });
    expect((await t.req("PUT", "/classes/settings", { ...SETTINGS, online: true })).statusCode).toBe(200);
    const typeId = (await t.req("POST", "/class-pack-types", { ...PACK, name: "Trio", classes: 3, priceCents: 3000, validDays: 10 })).json().id as string;
    await t.pub(`/classes/${t.slug}/pack/buy`, { typeId, name: "Di Vance", email: `di${uniq()}@example.com`, confirmationTokenId: "ctoken_c9" });
    const card = (await db.query("SELECT id FROM class_packs WHERE business_id = $1 AND status = 'active'", [t.businessId])).rows[0].id as string;
    const admin = await t.staffUser("admin");
    const before = refunds.length;
    expect((await t.req("POST", `/class-packs/${card}/refund`, {}, admin.cookie)).json()).toMatchObject({ classes: 3, refundedCents: 3000 });
    expect(refunds.length).toBe(before + 1);
    expect(refunds.at(-1)!.form.get("amount")).toBe("3000");

    const clientId = await t.client("Ed Moon");
    const packId = (await t.req("POST", "/class-packs", { clientId, typeId, method: "cash" })).json().id as string;
    const b = (await t.req("POST", `/class-sessions/${classId}/${t.day}/bookings`, { clientId })).json();
    await happened(b.id, 3);
    const yesterday = plusDays(today(), -1);
    await db.query("UPDATE class_packs SET expires_on = $2 WHERE id = $1", [packId, yesterday]);
    expect(await expirePacks(db, crypto)).toBeGreaterThanOrEqual(1);
    const p = await packOf(packId);
    expect(p).toMatchObject({ status: "closed", kept_classes: 2, closed_on: yesterday });
    expect((await db.query("SELECT sale_date, total_cents FROM sales WHERE id = $1", [p.kept_sale_id])).rows[0]).toEqual({ sale_date: yesterday, total_cents: 2000 });
    expect(await useSales(packId)).toEqual([{ sale_date: plusDays(today(), -3), total_cents: 1000 }]);
    expect(await booksAgree(t.businessId)).toBe(true);
    // Audit events hold ids only.
    const meta = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'class_pack.%'", [t.businessId])).rows.map((r) => JSON.stringify(r.metadata ?? {}));
    expect(meta.join(" ")).not.toMatch(/Di Vance|Ed Moon|@example/);
  });
});

describe("class reminders", () => {
  it("everyone booked is reminded the owner's hours before class, once; not the waitlist, nor someone who booked inside those hours", async () => {
    const t = await setup();
    const classId = await t.makeClass({ capacity: 2 });
    expect((await t.req("PUT", "/classes/settings", { ...SETTINGS, reminderHours: 168 })).statusCode).toBe(200);
    const m = await t.member(await t.plan(), "Fay Lund");
    await t.pub("/member/classes/book", { token: m.token, memberId: m.memberId, classId, date: t.day });
    const dropEmail = `gus${uniq()}@example.com`;
    await t.req("POST", `/class-sessions/${classId}/${t.day}/bookings`, { clientId: await t.client("Gus Hale", dropEmail) });
    const waitEmail = `hal${uniq()}@example.com`;
    await t.req("POST", `/class-sessions/${classId}/${t.day}/bookings`, { clientId: await t.client("Hal Ives", waitEmail), waitlist: true });
    await db.query("UPDATE class_bookings SET created_at = now() - interval '10 days', changed_at = NULL WHERE business_id = $1", [t.businessId]);
    // Booked inside the reminder hours: already had the booking email.
    const lateEmail = `ivy${uniq()}@example.com`;
    await t.req("POST", `/class-sessions/${classId}/${plusDays(t.day, 1)}/bookings`, { clientId: await t.client("Ivy Jay", lateEmail) });

    await sendClassReminders(db, crypto, "https://app.example.com");
    const reminder = (to: string) => mailsTo(to).filter((x) => text(x.raw).includes("This is a reminder"));
    expect(reminder(m.email)).toHaveLength(1);
    expect(text(reminder(m.email)[0]!.raw)).toContain("Spin class");
    expect(text(reminder(m.email)[0]!.raw)).toContain("/member#");
    expect(text(reminder(dropEmail)[0]!.raw)).toContain("/class-booking#");
    expect(reminder(waitEmail)).toHaveLength(0);
    expect(reminder(lateEmail)).toHaveLength(0);
    await sendClassReminders(db, crypto, "https://app.example.com");
    expect(reminder(m.email)).toHaveLength(1);
  });

  it("are off at 0 hours; leave the class's name out where HIPAA applies; pack holders get their pack's link", async () => {
    const t = await setup({ hipaa: true });
    const classId = await t.makeClass({ capacity: 5 });
    expect((await t.req("PUT", "/classes/settings", { ...SETTINGS, reminderHours: 0 })).statusCode).toBe(200);
    const email = `jan${uniq()}@example.com`;
    const clientId = await t.client("Jan Kerr", email);
    const typeId = (await t.req("POST", "/class-pack-types", { ...PACK, priceCents: 0 })).json().id as string;
    await t.req("POST", "/class-packs", { clientId, typeId });
    expect((await t.req("POST", `/class-sessions/${classId}/${t.day}/bookings`, { clientId })).json().kind).toBe("pack");
    await db.query("UPDATE class_bookings SET created_at = now() - interval '10 days' WHERE business_id = $1", [t.businessId]);
    const reminder = () => mailsTo(email).filter((x) => text(x.raw).includes("This is a reminder"));
    await sendClassReminders(db, crypto, "https://app.example.com");
    expect(reminder()).toHaveLength(0);
    await db.query("UPDATE businesses SET class_reminder_hours = 168 WHERE id = $1", [t.businessId]);
    await sendClassReminders(db, crypto, "https://app.example.com");
    expect(reminder()).toHaveLength(1);
    const body = text(reminder()[0]!.raw);
    expect(body).not.toContain("Spin");
    expect(body).toContain("booked for the class at");
    expect(body).toContain("/class-pack#");
    // The purchase email leaves the pack's name out too.
    expect(mailsTo(email).some((x) => text(x.raw).includes("Your class pack has 5 classes"))).toBe(true);
  });
});

describe("classes and packs while signed in to the client portal", () => {
  it("go on the signed-in client's own record, email the address on it, and refuse anyone else's", async () => {
    const t = await setup({ stripe: true });
    await db.query("UPDATE businesses SET classes_online = true, portal_enabled = true, booking_enabled = true WHERE id = $1", [t.businessId]);
    const email = `jamie${uniq()}@example.com`;
    const jamie = await t.client("Jamie Rivera", email);
    const riley = await t.client("Riley Rivera", email);
    const sam = await t.client("Sam Lee", `sam${uniq()}@example.com`);
    await t.pub(`/portal/${t.slug}/code`, { email });
    const login = await t.pub(`/portal/${t.slug}/login`, { email, code: lastPortalCode(email) });
    const cookie = `sas_portal=${login.cookies.find((c) => c.name === "sas_portal")!.value}`;
    const own = (url: string, payload: object, as = cookie) => app.inject({ method: "POST", url: `/api/portal/${t.slug}${url}`, headers: { ...H, cookie: as }, payload });

    // The portal links to what's sold online; the details say who already has a membership.
    expect((await t.pub(`/portal/${t.slug}`)).json()).toMatchObject({ classesPath: `/book-class/${t.slug}`, joinPath: null });
    await t.plan({ online: true });
    expect((await t.pub(`/portal/${t.slug}`)).json().joinPath).toBe(`/join/${t.slug}`);
    const details = await app.inject({ method: "GET", url: `/api/portal/${t.slug}/booking-details`, headers: { cookie } });
    expect(details.json().clients).toMatchObject([{ id: jamie, member: false }, { id: riley, member: false }]);

    const free = await t.makeClass({ dropinCents: 0 });
    const what = { classId: free, date: t.day };
    // What was typed doesn't matter: the record's own name and email count, and the new phone number is saved.
    const r = await own("/class-book", { ...what, clientId: riley, name: "Someone Else", email: "else@example.com", phone: "555-010-0777" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().status).toBe("booked");
    expect((await db.query("SELECT client_id FROM class_bookings WHERE business_id = $1", [t.businessId])).rows).toEqual([{ client_id: riley }]);
    expect(mailsTo(email).filter((m) => m.raw.includes("class"))).not.toHaveLength(0);
    expect(mailsTo("else@example.com")).toHaveLength(0);
    const people = (await t.req("GET", "/clients")).json().clients as Array<{ id: string; phone: string }>;
    expect(people).toHaveLength(3);
    expect(people.find((c) => c.id === riley)!.phone).toBe("555-010-0777");
    expect((await own("/class-book", { ...what, clientId: riley })).json().error).toBe("already_booked");
    expect((await own("/class-book", { ...what, clientId: sam })).statusCode).toBe(404);
    expect((await own("/class-book", { ...what, clientId: jamie }, "sas_portal=nope")).statusCode).toBe(401);
    // An id without the portal's sign-in means nothing: they're a new client, by the email typed.
    expect((await t.pub(`/classes/${t.slug}/book`, { ...what, clientId: jamie, name: "Alex Kim", email: "alex.kim@example.com" })).json().status).toBe("booked");
    expect((await t.req("GET", "/clients")).json().clients).toHaveLength(4);

    const typeId = (await t.req("POST", "/class-pack-types", { name: "Five classes", classes: 5, priceCents: 5000, validDays: 90, online: true })).json().id as string;
    const pack = await own("/class-pack", { typeId, confirmationTokenId: "ctoken_debit1", clientId: jamie });
    expect(pack.statusCode, pack.body).toBe(200);
    expect(pack.json().status).toBe("active");
    expect((await db.query("SELECT client_id FROM class_packs WHERE business_id = $1", [t.businessId])).rows).toEqual([{ client_id: jamie }]);
    expect(mailsTo(email).some((m) => tokenIn(m.raw))).toBe(true);
    expect((await own("/class-pack", { typeId, confirmationTokenId: "ctoken_debit2", clientId: sam })).statusCode).toBe(404);
    const audit = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action IN ('class.book','class_pack.start')", [t.businessId])).rows;
    expect(JSON.stringify(audit)).not.toMatch(/Riley|Jamie|example\.com|555/);
  });
});
