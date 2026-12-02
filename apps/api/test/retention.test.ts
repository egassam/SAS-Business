import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const client = async (name: string, extra: object = {}) => (await req("POST", "/clients", { name, ...extra })).json().id as string;
  const service = (await req("POST", "/services", { name: "Massage", durationMinutes: 60 })).json().id as string;
  const book = async (clientId: string, daysFromToday: number, startMinute = 600, staffUserId = ownerId) => {
    const r = await req("POST", "/appointments", { staffUserId, clientId, serviceId: service, date: plusDays(today(), daysFromToday), startMinute, durationMinutes: 60, allowOutsideHours: true });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, uid, role]);
    return { cookie: u.cookie, id: uid as string };
  };
  return { businessId, ownerId, cookie, req, client, service, book, member };
}

describe("bring clients back", () => {
  it("lists who's past their usual time and not booked, most overdue first, with numbers", async () => {
    const t = await setup();
    const riley = await t.client("Riley Park", { phone: "555-010-0101", email: "riley@example.com" });
    for (const d of [-91, -63, -35]) await t.book(riley, d); // every 4 weeks, last 5 weeks ago: 7 days late
    const jordan = await t.client("Jordan Kim");
    await t.book(jordan, -50, 720); // once, 50 days ago: 20 days past the 30-day check-in
    const booked = await t.client("Sam Lee");
    await t.book(booked, -40, 840);
    await t.book(booked, 5, 840); // already booked
    const noShow = await t.client("Casey Fox");
    const missed = await t.book(noShow, -45, 900);
    await t.req("POST", `/appointments/${missed}/no-show`, { date: plusDays(today(), -45), noShow: true }); // never came in
    await t.client("Never In");

    const r = await t.req("GET", "/retention");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.clients.map((c: { name: string }) => c.name)).toEqual(["Jordan Kim", "Riley Park"]);
    expect(body.clients[1]).toMatchObject({ clientId: riley, state: "late", usualGapDays: 28, daysLate: 7, phone: "555-010-0101", email: "riley@example.com", lastVisit: plusDays(today(), -35) });
    expect(body.numbers).toMatchObject({ periodDays: 90, activeClients: 3, late: 2, newClients: 3, cameBack: 1 }); // Riley, Jordan and Sam are new; Riley came back
    const audit = (await db.query("SELECT metadata, resource_id FROM audit_events WHERE business_id = $1 AND action = 'retention.view'", [t.businessId])).rows;
    expect(audit).toEqual([{ metadata: { count: 2 }, resource_id: null }]);

    // One client, for booking the next visit after checkout.
    const one = (await t.req("GET", `/retention/${riley}`)).json();
    expect(one).toMatchObject({ state: "late", usualGapDays: 28, suggestedDate: plusDays(today(), 28), serviceId: t.service, staffUserId: t.ownerId });
  });

  it("skip for now, don't suggest, and suggest again", async () => {
    const t = await setup();
    const a = await t.client("Riley Park");
    await t.book(a, -60);
    const names = async () => (await t.req("GET", "/retention")).json();
    expect((await names()).clients).toHaveLength(1);
    expect((await t.req("POST", `/retention/${a}`, { action: "skip" })).json()).toEqual({ ok: true, snoozeUntil: plusDays(today(), 30) });
    expect((await names()).clients).toHaveLength(0);
    await t.req("POST", `/retention/${a}`, { action: "off" });
    expect((await names()).notSuggested).toEqual([{ clientId: a, name: "Riley Park" }]);
    await t.req("POST", `/retention/${a}`, { action: "on" });
    const back = await names();
    expect(back.clients).toHaveLength(1);
    expect(back.notSuggested).toHaveLength(0);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'client.retention_update' ORDER BY occurred_at", [t.businessId])).rows;
    expect(audit.map((r) => r.metadata.action)).toEqual(["skip", "off", "on"]);
    expect((await t.req("POST", `/retention/${a}`, { action: "forever" })).statusCode).toBe(400);
  });

  it("is for people who book, and only their own clients", async () => {
    const t = await setup();
    const mine = await t.client("Owner's Client");
    await t.book(mine, -60);
    const keeper = await t.member("bookkeeper");
    expect((await t.req("GET", "/retention", undefined, keeper.cookie)).statusCode).toBe(403);
    const staff = await t.member("staff");
    expect((await t.req("GET", "/retention", undefined, staff.cookie)).json().clients).toEqual([]);
    expect((await t.req("GET", `/retention/${mine}`, undefined, staff.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", `/retention/${mine}`, { action: "off" }, staff.cookie)).statusCode).toBe(404);
    // The front desk books for everyone.
    const desk = await t.member("front_desk");
    expect((await t.req("GET", "/retention", undefined, desk.cookie)).json().clients).toHaveLength(1);
    // Another business can't reach it.
    const other = await setup();
    expect((await other.req("GET", `/retention/${mine}`)).statusCode).toBe(404);
  });
});

describe("birthday, referral and the home screen count", () => {
  it("keeps the birthday (month and day, encrypted) and who referred them", async () => {
    const t = await setup();
    const sam = await t.client("Sam Lee");
    const jamie = await t.client("Jamie Rivera");
    const put = (id: string, body: object) => app.inject({ method: "PUT", url: `/api/businesses/${t.businessId}/clients/${id}/details`, headers: { ...H, cookie: t.cookie }, payload: body });
    expect((await put(jamie, { birthday: "3/14", referredById: sam })).json()).toEqual({ birthday: "03-14", referredById: sam });
    const stored = (await db.query("SELECT birthday_enc FROM clients WHERE id = $1", [jamie])).rows[0].birthday_enc;
    expect(stored).not.toContain("03-14");
    const view = (await t.req("GET", `/clients/${jamie}`)).json();
    expect(view).toMatchObject({ birthday: "03-14", referredBy: { id: sam, name: "Sam Lee" } });
    expect((await put(jamie, { birthday: "2/30" })).statusCode).toBe(400);
    expect((await put(jamie, { birthday: "", referredById: jamie })).statusCode).toBe(400);
    const other = await setup();
    const stranger = await other.client("Not Yours");
    expect((await put(jamie, { referredById: stranger })).statusCode).toBe(400);
    expect((await put(jamie, { birthday: "" })).json()).toEqual({ birthday: "", referredById: null });
  });

  it("counts who to bring back for the home screen, without names", async () => {
    const t = await setup();
    const a = await t.client("Riley Park");
    await t.book(a, -60);
    const r = (await t.req("GET", "/retention/summary")).json();
    expect(r).toEqual({ due: 0, late: 1 });
  });
});
