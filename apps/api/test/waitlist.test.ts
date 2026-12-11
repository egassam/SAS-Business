import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp, turnOnTwoStep } from "./helpers.js";

const PUBLIC = "https://app.example.com";
let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db } = await setupApp({ PUBLIC_URL: PUBLIC }));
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
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const offerIn = (raw: string) => /\/waitlist#([A-Za-z0-9_-]+)/.exec(body(raw))?.[1] ?? null;
const mailsTo = (to: string) => inbox.filter((m) => m.to === to);
const offersTo = (to: string) => mailsTo(to).filter((m) => /A time opened up/.test(m.raw));
let n = 0;
const uniq = () => `${++n}-${Date.now() % 100000}`;

/** One provider, 9:00-12:00 every day, 60-minute service, no buffer: 9:00, 10:00 and 11:00 can be booked. */
async function setup(opts: { waitlist?: boolean; cutoffHours?: number } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
  const slug = `hh-wait-${uniq()}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: `owner${uniq()}@example.com`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  if (opts.waitlist !== false) expect((await req("PUT", "/waitlist/settings", { enabled: true, cutoffHours: opts.cutoffHours ?? 2 })).statusCode).toBe(200);
  const pub = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/book/${slug}${url}`, headers: H, payload });
  const offer = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/waitlist-offer/${url}`, headers: H, payload });
  /** Books a time online for a new client; returns the appointment id. */
  const book = async (date: string, startMinute: number, email = `c${uniq()}@example.com`) => {
    const r = await pub("", { agreePolicy: true, serviceId: svc, date, startMinute, name: "Booked Client", email, phone: "(555) 010-9999" });
    expect(r.statusCode).toBe(201);
    const appts = (await req("GET", `/appointments?from=${date}&to=${date}`)).json().visits as Array<{ appointmentId: string; startMinute: number }>;
    return appts.find((a) => a.startMinute === startMinute)!.appointmentId;
  };
  const join = (email: string, extra: object = {}, date = plusDays(utcToday(), 5)) =>
    pub("/waitlist", { serviceId: svc, fromDate: date, toDate: date, times: [], name: "Wanda Waiting", email, phone: "(555) 010-2222", ...extra });
  return { cookie, businessId, base, ownerId, req, svc, slug, pub, offer, book, join };
}

describe("waitlist that fills cancellations", () => {
  it("clients join from the booking page; a cancellation emails everyone who fits; the first to book gets it", async () => {
    const t = await setup();
    const d = plusDays(utcToday(), 5);
    // The day is full.
    const first = await t.book(d, 540);
    await t.book(d, 600);
    await t.book(d, 660);
    expect((await app.inject({ method: "GET", url: `/api/book/${t.slug}` })).json().waitlist).toBe(true);

    const wanda = `wanda${uniq()}@example.com`;
    const otto = `otto${uniq()}@example.com`;
    const eve = `eve${uniq()}@example.com`;
    expect((await t.join(wanda)).json()).toEqual({ ok: true, emailed: true });
    expect(mailsTo(wanda).at(-1)!.raw).toMatch(/You're on the waitlist/);
    await t.join(otto, { times: ["morning"] });
    await t.join(eve, { times: ["evening"] });
    expect(offersTo(wanda)).toHaveLength(0); // nothing open yet

    // Staff cancel the 9:00 visit: everyone who fits is emailed at once; the evening person isn't.
    const cancelled = await t.req("POST", `/appointments/${first}/cancel`, { date: d });
    expect(cancelled.json()).toMatchObject({ ok: true, waitlistOffered: 2 });
    expect(offersTo(wanda)).toHaveLength(1);
    expect(offersTo(otto)).toHaveLength(1);
    expect(offersTo(eve)).toHaveLength(0);
    const offerMail = body(offersTo(wanda)[0]!.raw);
    expect(offerMail).toMatch(/9:00 AM/);
    expect(offerMail).not.toMatch(/massage/i); // no service or health details in the email

    const wTok = offerIn(offersTo(wanda)[0]!.raw)!;
    const oTok = offerIn(offersTo(otto)[0]!.raw)!;
    const info = (await t.offer("open", { token: wTok })).json();
    expect(info).toMatchObject({ business: "Healing Hands", date: d, startMinute: 540, available: true });
    expect((await t.offer("book", { token: wTok })).statusCode).toBe(400); // must agree to the policy
    const booked = await t.offer("book", { token: wTok, agreePolicy: true });
    expect(booked.statusCode).toBe(201);
    expect(booked.json()).toMatchObject({ ok: true, date: d, startMinute: 540, emailed: true });
    expect(mailsTo(wanda).at(-1)!.raw).toMatch(/Your appointment is booked/);

    // Otto was second: the time is gone, and he stays on the waitlist.
    expect((await t.offer("open", { token: oTok })).json().available).toBe(false);
    const late = await t.offer("book", { token: oTok, agreePolicy: true });
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toMatch(/someone else booked/);
    // Wanda's link no longer works; she was matched to a new client record with the visit.
    expect((await t.offer("open", { token: wTok })).statusCode).toBe(404);
    const appts = (await t.req("GET", `/appointments?from=${d}&to=${d}`)).json().visits as Array<{ startMinute: number; clientName: string }>;
    expect(appts.find((a) => a.startMinute === 540)!.clientName).toBe("Wanda Waiting");

    const list = (await t.req("GET", "/waitlist")).json().entries as Array<{ email: string }>;
    expect(list.map((e) => e.email).sort()).toEqual([eve, otto].sort());

    // Otto leaves from his link.
    expect((await t.offer("leave", { token: oTok })).json()).toEqual({ ok: true });
    expect(((await t.req("GET", "/waitlist")).json().entries as unknown[]).length).toBe(1);

    // Audit holds ids only.
    const audit = (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'waitlist.%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["waitlist.join", "waitlist.offer", "waitlist.book", "waitlist.leave", "waitlist.list"]));
    for (const a of audit) expect(a.m).not.toMatch(/Wanda|wanda|example\.com/);
  });

  it("a client's own cancel or move from their email link also fills the time", async () => {
    const t = await setup();
    const d = plusDays(utcToday(), 6);
    const client = `jo${uniq()}@example.com`;
    await t.book(d, 540, client);
    await t.book(d, 600);
    await t.book(d, 660);
    const wanda = `wanda${uniq()}@example.com`;
    await t.join(wanda, {}, d);
    const token = /\/visit#([A-Za-z0-9_-]+)/.exec(body(mailsTo(client).at(-1)!.raw))![1]!;
    expect((await app.inject({ method: "POST", url: "/api/visit/cancel", headers: H, payload: { token } })).statusCode).toBe(200);
    expect(offersTo(wanda)).toHaveLength(1);
  });

  it("offers a time that is already open as soon as someone joins", async () => {
    const t = await setup();
    const d = plusDays(utcToday(), 4);
    await t.book(d, 540);
    const wanda = `wanda${uniq()}@example.com`;
    await t.join(wanda, {}, d);
    expect(offersTo(wanda)).toHaveLength(1);
    expect(body(offersTo(wanda)[0]!.raw)).toMatch(/10:00 AM/);
  });

  it("doesn't offer an opening closer than the owner's cutoff, or when the waitlist is off", async () => {
    const t = await setup({ cutoffHours: 72 });
    const d = plusDays(utcToday(), 2);
    const first = await t.book(d, 540);
    await t.book(d, 600);
    await t.book(d, 660);
    const wanda = `wanda${uniq()}@example.com`;
    await t.join(wanda, {}, d);
    expect((await t.req("POST", `/appointments/${first}/cancel`, { date: d })).json().waitlistOffered).toBe(0);

    const off = await setup({ waitlist: false });
    expect((await app.inject({ method: "GET", url: `/api/book/${off.slug}` })).json().waitlist).toBe(false);
    expect((await off.join(`x${uniq()}@example.com`)).statusCode).toBe(404);
  });

  it("refuses bad dates and robots", async () => {
    const t = await setup();
    const today = utcToday();
    expect((await t.join(`a${uniq()}@example.com`, { fromDate: plusDays(today, 5), toDate: plusDays(today, 3) })).statusCode).toBe(400);
    expect((await t.join(`a${uniq()}@example.com`, { fromDate: plusDays(today, 40), toDate: plusDays(today, 41) })).statusCode).toBe(400);
    expect((await t.join(`a${uniq()}@example.com`, { website: "spam" })).statusCode).toBe(400);
    expect((await t.join(`a${uniq()}@example.com`, { times: ["midnight"] })).statusCode).toBe(400);
  });

  it("staff add their client, see the list and remove; only the owner changes settings", async () => {
    const t = await setup();
    const clientId = (await t.req("POST", "/clients", { name: "Sam Staffadded", email: `sam${uniq()}@example.com`, phone: "(555) 010-3333" })).json().id;
    const d = plusDays(utcToday(), 8);
    const added = await t.req("POST", "/waitlist", { clientId, serviceId: t.svc, staffUserId: t.ownerId, fromDate: d, toDate: plusDays(d, 3), times: ["morning", "afternoon"] });
    expect(added.statusCode).toBe(201);
    const entries = (await t.req("GET", "/waitlist")).json().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ clientId, name: "Sam Staffadded", source: "staff", staffName: expect.any(String), times: ["morning", "afternoon"] });
    expect((await t.req("POST", `/waitlist/${added.json().id}/remove`, {})).json()).toEqual({ ok: true });
    expect((await t.req("GET", "/waitlist")).json().entries).toHaveLength(0);
    // Another business can't touch it.
    const other = await setup();
    expect((await other.req("POST", "/waitlist", { clientId, serviceId: t.svc, fromDate: d, toDate: d, times: [] })).statusCode).toBe(404);
    expect((await t.req("GET", "/waitlist/settings")).json()).toMatchObject({ enabled: true, cutoffHours: 2, bookingEnabled: true, canManage: true });
  });
});

describe("last-minute openings", () => {
  it("lists open times per service for a day, for a post or an email", async () => {
    const t = await setup();
    const d = plusDays(utcToday(), 3);
    await t.book(d, 600);
    const r = (await t.req("GET", `/openings?date=${d}`)).json();
    expect(r).toMatchObject({ date: d, bookingOff: false, bookingPath: `/book/${t.slug}` });
    expect(r.services).toEqual([{ id: t.svc, name: "60-minute massage", durationMinutes: 60, times: [540, 660] }]);
  });
});

describe("whether HIPAA applies (owner's answer)", () => {
  it("starts from the business type, and only the owner changes it", async () => {
    const { cookie } = await signUp(app);
    // Health businesses require two-step sign-in.
    await turnOnTwoStep(app, cookie);
    const make = async (templateId: string) =>
      (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: `B ${templateId}`, templateId, timezone: "UTC" } })).json().id as string;
    const get = async (id: string) => (await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } })).json().hipaa;
    const massage = await make("massage");
    const salon = await make("salon");
    expect(await get(massage)).toBe(true);
    expect(await get(salon)).toBe(false);
    expect((await app.inject({ method: "PUT", url: `/api/businesses/${massage}/hipaa`, headers: { ...H, cookie }, payload: { hipaa: false } })).json()).toEqual({ hipaa: false });
    expect(await get(massage)).toBe(false);
    // A team member can't change it.
    const other = await signUp(app);
    const otherId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: other.cookie } })).json().user.id;
    await turnOnTwoStep(app, other.cookie);
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'admin')", [massage, otherId]);
    expect((await app.inject({ method: "PUT", url: `/api/businesses/${massage}/hipaa`, headers: { ...H, cookie: other.cookie }, payload: { hipaa: true } })).statusCode).toBe(403);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'business.hipaa_update'", [massage])).rows;
    expect(audit).toEqual([{ metadata: { hipaa: false } }]);
  });

  it("with HIPAA on, another provider only sees waitlist entries for them or anyone; with it off, everyone who books sees all", async () => {
    const t = await setup();
    await t.req("PUT", "/hipaa", { hipaa: true });
    // A second provider, with working hours.
    const b = await signUp(app);
    const bId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: b.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, bId]);
    await t.req("PUT", `/staff/${bId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
    const asB = () => app.inject({ method: "GET", url: `${t.base}/waitlist`, headers: { cookie: b.cookie } });
    // Asks for the owner by name; another asks for anyone; the owner's own client added by staff.
    expect((await t.join(`forowner${uniq()}@example.com`, { staffId: t.ownerId, fromDate: plusDays(utcToday(), 20), toDate: plusDays(utcToday(), 20) })).statusCode).toBe(201);
    await t.join(`anyone${uniq()}@example.com`, { fromDate: plusDays(utcToday(), 20), toDate: plusDays(utcToday(), 20) });
    const clientId = (await t.req("POST", "/clients", { name: "Owner Client", email: `oc${uniq()}@example.com`, phone: "(555) 010-3333" })).json().id;
    await t.req("POST", "/waitlist", { clientId, serviceId: t.svc, staffUserId: null, fromDate: plusDays(utcToday(), 20), toDate: plusDays(utcToday(), 20), times: [] });
    expect((await t.req("GET", "/waitlist")).json().entries).toHaveLength(3);
    const on = (await asB()).json().entries as Array<{ name: string; clientVisible: boolean }>;
    expect(on.map((e) => e.name)).toEqual(["Wanda Waiting"]); // only the "anyone" entry

    await t.req("PUT", "/hipaa", { hipaa: false });
    const off = (await asB()).json().entries as Array<{ name: string; clientId: string | null; clientVisible: boolean }>;
    expect(off).toHaveLength(3);
    // The owner's client is listed by name, but their client page stays closed to B.
    expect(off.find((e) => e.clientId === clientId)).toMatchObject({ name: "Owner Client", clientVisible: false });
    expect((await app.inject({ method: "GET", url: `${t.base}/clients/${clientId}`, headers: { cookie: b.cookie } })).statusCode).toBe(404);
  });
});
