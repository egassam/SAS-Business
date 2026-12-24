import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { allPartsOn, H, lastPortalCode, setupApp, signUp } from "./helpers.js";

/** Booking and joining the waitlist while signed in to the client portal (owner, 2026-12-23). Fake data only. */
let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db } = await setupApp({ PUBLIC_URL: "https://app.example.com" }));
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
const day = (n = 5) => plusDays(utcToday(), n);
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailsTo = (to: string) => inbox.filter((m) => m.to === to);
const everyDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 }));
let n = 0;
const uniq = () => `${++n}-${Date.now() % 100000}`;

/** The owner's client Jamie, with Riley on the same email when `family`. */
async function setup(opts: { family?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await allPartsOn(db, businessId);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id as string;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: everyDay });
  const slug = `portal-book-${uniq()}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc], portalEnabled: true });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: `owner${uniq()}@example.com`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  await req("PUT", "/waitlist/settings", { enabled: true, cutoffHours: 2 });
  const email = `jamie${uniq()}@example.com`;
  const jamie = (await req("POST", "/clients", { name: "Jamie Rivera", phone: "555-010-0101", email })).json().id as string;
  const riley = opts.family ? ((await req("POST", "/clients", { name: "Riley Rivera", email })).json().id as string) : "";
  const pub = (method: "GET" | "POST", url: string, payload?: object, portalCookie?: string) =>
    app.inject({ method, url, headers: { ...(method === "GET" ? {} : H), ...(portalCookie ? { cookie: portalCookie } : {}) }, ...(payload ? { payload } : {}) });
  await pub("POST", `/api/portal/${slug}/code`, { email });
  const login = await pub("POST", `/api/portal/${slug}/login`, { email, code: lastPortalCode(email) });
  const session = `sas_portal=${login.cookies.find((c) => c.name === "sas_portal")!.value}`;
  const visit = (over: object = {}) => ({ serviceId: svc, date: day(), startMinute: 540, agreePolicy: true, name: "Jamie Rivera", email, phone: "555-010-0101", ...over });
  const book = (over: object = {}, as: string | undefined = session) => pub("POST", `/api/portal/${slug}/book`, visit({ clientId: jamie, ...over }), as);
  const people = async () => (await db.query<{ id: string }>("SELECT id FROM clients WHERE business_id = $1", [businessId])).rows.length;
  const visits = async () => (await db.query<{ client_id: string; staff_user_id: string }>("SELECT client_id, staff_user_id FROM appointments WHERE business_id = $1 AND cancelled_at IS NULL ORDER BY created_at", [businessId])).rows;
  /** Another provider with the same hours, who can't see the owner's clients. */
  const addProvider = async () => {
    const p = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: p.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [businessId, id]);
    await req("PUT", `/staff/${id}/hours`, { hours: everyDay });
    return { id, sees: async () => (await app.inject({ method: "GET", url: `/api/businesses/${businessId}/clients/${jamie}`, headers: { cookie: p.cookie } })).statusCode === 200 };
  };
  return { businessId, ownerId, req, svc, slug, email, jamie, riley, pub, session, visit, book, people, visits, addProvider };
}

describe("booking while signed in to the client portal", () => {
  it("gives the booking page the signed-in client's details, and nobody else's", async () => {
    const t = await setup({ family: true });
    const url = `/api/portal/${t.slug}/booking-details`;
    expect((await t.pub("GET", url)).json()).toEqual({ clients: [] });
    expect((await t.pub("GET", url, undefined, "sas_portal=not-a-real-session-token")).json()).toEqual({ clients: [] });
    expect((await t.pub("GET", url, undefined, t.session)).json()).toEqual({
      clients: [
        { id: t.jamie, name: "Jamie Rivera", email: t.email, phone: "555-010-0101", student: false, member: false, membershipId: null },
        { id: t.riley, name: "Riley Rivera", email: t.email, phone: "", student: false, member: false, membershipId: null },
      ],
    });
    // A session at one business says nothing at another.
    const other = await setup();
    expect((await t.pub("GET", `/api/portal/${other.slug}/booking-details`, undefined, t.session)).json()).toEqual({ clients: [] });
    const audit = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action = 'portal.booking_details'", [t.businessId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].m).not.toMatch(/Jamie|example\.com|555/);
  });

  it("books on their own record even with a different email and phone, and emails the address they typed", async () => {
    const t = await setup();
    const typed = `work${uniq()}@example.com`;
    const res = await t.book({ email: typed, phone: "555-010-0999" });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: "booked", emailed: true });
    expect(await t.people()).toBe(1);
    expect(await t.visits()).toEqual([{ client_id: t.jamie, staff_user_id: t.ownerId }]);
    expect(mailsTo(typed)).toHaveLength(1);
    expect(mailsTo(typed)[0]!.raw).toContain("Your appointment is booked");
    // Their forms link goes only to the address on file.
    expect(body(mailsTo(typed)[0]!.raw)).not.toContain("/intake#");
    expect((await t.book({ startMinute: 600 })).statusCode).toBe(201);
    expect(body(mailsTo(t.email).at(-1)!.raw)).toContain("/intake#");
    // For this booking only: the record keeps its email and phone.
    const c = (await t.req("GET", "/clients")).json().clients[0];
    expect(c).toMatchObject({ email: t.email, phone: "555-010-0101" });
  });

  it("saves a new phone number when they ask, and an old OK to texts ends with the old number", async () => {
    const t = await setup();
    await db.query("UPDATE clients SET text_ok = true WHERE id = $1", [t.jamie]);
    expect((await t.book({ phone: "555-010-0202", savePhone: true })).statusCode).toBe(201);
    expect((await t.req("GET", "/clients")).json().clients[0].phone).toBe("555-010-0202");
    expect((await db.query("SELECT text_ok FROM clients WHERE id = $1", [t.jamie])).rows[0].text_ok).toBe(false);
  });

  it("books for the family member they pick, and for nobody outside their sign-in", async () => {
    const t = await setup({ family: true });
    expect((await t.book({ clientId: t.riley, name: "Riley Rivera" })).statusCode).toBe(201);
    expect((await t.visits()).map((v) => v.client_id)).toEqual([t.riley]);
    const sam = (await t.req("POST", "/clients", { name: "Sam Lee", email: `sam${uniq()}@example.com` })).json().id;
    expect((await t.book({ clientId: sam, startMinute: 600 })).statusCode).toBe(404);
    expect((await t.book({ startMinute: 600 }, "sas_portal=not-a-real-session-token")).statusCode).toBe(401);
    // Another business's session or page.
    const other = await setup();
    expect((await t.book({ startMinute: 600 }, other.session)).statusCode).toBe(401);
    // The page anyone uses ignores a client id: nobody can book on a record by naming it.
    const anon = await t.pub("POST", `/api/book/${t.slug}`, t.visit({ clientId: t.jamie, name: "New Person", email: `new${uniq()}@example.com`, phone: "555-010-0777", startMinute: 600 }));
    expect(anon.statusCode).toBe(201);
    expect((await t.visits())[1]!.client_id).not.toBe(t.jamie);
  });

  it("asks before a provider who can't see their record gets it, and books nothing until they agree", async () => {
    const t = await setup();
    const dana = await t.addProvider();
    expect(await dana.sees()).toBe(false);
    // "Anyone" goes to the provider who already knows them.
    expect((await t.book()).json().status).toBe("booked");
    expect((await t.visits())[0]!.staff_user_id).toBe(t.ownerId);

    const ask = await t.book({ staffId: dana.id, startMinute: 600 });
    expect(ask.statusCode).toBe(200);
    expect(ask.json()).toMatchObject({ status: "share_needed", staffId: dana.id });
    expect(await t.visits()).toHaveLength(1);
    expect(await dana.sees()).toBe(false);
    // An OK for someone else doesn't count.
    expect((await t.book({ staffId: dana.id, startMinute: 600, shareWith: t.ownerId })).json().status).toBe("share_needed");

    expect((await t.book({ staffId: dana.id, startMinute: 600, shareWith: dana.id })).json().status).toBe("booked");
    expect(await t.people()).toBe(1);
    expect(await dana.sees()).toBe(true);
    const share = (await db.query("SELECT kind, source FROM client_access WHERE client_id = $1 AND user_id = $2", [t.jamie, dana.id])).rows[0];
    expect(share).toEqual({ kind: "shared", source: "booking" });
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'client.sharing_update'", [t.businessId])).rows;
    expect(audit.map((a) => a.metadata)).toEqual([{ providerId: dana.id, clientAgreed: true, source: "booking" }]);
  });

  it("an unpaid no-show charge still stops the booking, and says why only at the address on file", async () => {
    const t = await setup();
    const past = plusDays(utcToday(), -3);
    const id = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.jamie, serviceId: t.svc, date: past, startMinute: 540, durationMinutes: 60, emailClient: false })).json().id;
    await db.query("INSERT INTO visit_outcomes (business_id, appointment_id, visit_date, client_id, kind, fee_cents, fee_status, created_by) VALUES ($1,$2,$3,$4,'no_show',5000,'owed',$5)", [t.businessId, id, past, t.jamie, t.ownerId]);
    const typed = `else${uniq()}@example.com`;
    const before = mailsTo(t.email).length;
    expect((await t.book({ email: typed })).json()).toEqual({ status: "not_booked", ok: false });
    expect(await t.visits()).toHaveLength(1);
    expect(mailsTo(typed)).toHaveLength(0);
    expect(mailsTo(t.email).length).toBe(before + 1);
  });

  it("joins the waitlist on their own record; an opening with a new provider asks first, then books on that record", async () => {
    const t = await setup();
    const dana = await t.addProvider();
    // Dana's morning is full, so the opening comes when one visit is cancelled.
    const ids: string[] = [];
    for (const [i, startMinute] of [540, 600, 660].entries()) {
      const r = await t.pub("POST", `/api/book/${t.slug}`, t.visit({ staffId: dana.id, startMinute, name: `Filler ${i}`, email: `filler${uniq()}@example.com`, phone: `555-010-08${i}0` }));
      expect(r.statusCode).toBe(201);
      ids.push((await db.query("SELECT id FROM appointments WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [t.businessId])).rows[0].id);
    }
    const typed = `wait${uniq()}@example.com`;
    const join = await t.pub("POST", `/api/portal/${t.slug}/waitlist`, { serviceId: t.svc, staffId: dana.id, fromDate: day(), toDate: day(), times: [], name: "Jamie Rivera", email: typed, phone: "555-010-0101", clientId: t.jamie }, t.session);
    expect(join.statusCode).toBe(201);
    expect(join.json()).toEqual({ ok: true, emailed: true });
    expect((await t.req("GET", "/waitlist")).json().entries).toEqual([expect.objectContaining({ clientId: t.jamie, name: "Jamie Rivera", hasEmail: true })]);

    // Dana's own cancel (the owner can't see Dana's clients): the opening is emailed to the address typed.
    await db.query("UPDATE clients SET share_all = true WHERE business_id = $1 AND id <> $2", [t.businessId, t.jamie]);
    expect((await t.req("POST", `/appointments/${ids[0]}/cancel`, { date: day() })).json()).toMatchObject({ waitlistOffered: 1 });
    const token = /\/waitlist#([A-Za-z0-9_-]+)/.exec(body(mailsTo(typed).at(-1)!.raw))![1]!;
    const offer = (url: string, payload: object) => t.pub("POST", `/api/waitlist-offer/${url}`, { token, ...payload });
    expect((await offer("open", {})).json()).toMatchObject({ available: true, shareNeeded: true });
    expect((await offer("book", { agreePolicy: true })).json().error).toBe("share_needed");
    expect(await dana.sees()).toBe(false);
    const booked = await offer("book", { agreePolicy: true, shareOk: true });
    expect(booked.statusCode).toBe(201);
    expect(booked.json().emailed).toBe(true);
    expect((await t.visits()).at(-1)).toEqual({ client_id: t.jamie, staff_user_id: dana.id });
    expect(await t.people()).toBe(4);
    expect(await dana.sees()).toBe(true);
  });
});
