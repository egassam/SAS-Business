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

const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Test Studio", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (c: string) => (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const as = req(cookie);
  const addClient = async (name: string) => (await as("POST", "/clients", { name, phone: "555-010-0000" })).json().id as string;
  const book = async (clientId: string, date: string, recurrence: object | null = null) => {
    const r = await as("POST", "/appointments", { staffUserId: ownerId, clientId, date, startMinute: 600, durationMinutes: 60, recurrence, allowOutsideHours: true });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  return { businessId, cookie, ownerId, as, req, addClient, book };
}

describe("a client's visits", () => {
  it("lists upcoming and past visits, with cancelled, skipped and no-shows marked, for this client only", async () => {
    const t = await setup();
    const today = todayUtc();
    const jamie = await t.addClient("Jamie Rivera");
    const other = await t.addClient("Alex Kim");
    const plain = await t.book(jamie, plusDays(today, -21));
    const missed = await t.book(jamie, plusDays(today, -14));
    expect((await t.as("POST", `/appointments/${missed}/no-show`, { date: plusDays(today, -14), noShow: true, chargeFee: false })).statusCode).toBe(200);
    const cancelled = await t.book(jamie, plusDays(today, 30));
    expect((await t.as("POST", `/appointments/${cancelled}/cancel`, { date: plusDays(today, 30) })).statusCode).toBe(200);
    const series = await t.book(jamie, plusDays(today, 1), { freq: "weekly", interval: 1, weekdays: [new Date(`${plusDays(today, 1)}T00:00:00Z`).getUTCDay()], end: { type: "count", count: 4 } });
    expect((await t.as("POST", `/appointments/${series}/cancel`, { date: plusDays(today, 8) })).statusCode).toBe(200);
    await t.book(other, plusDays(today, 2));

    const res = await t.as("GET", `/clients/${jamie}/visits`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.today).toBe(today);
    expect(body.upcoming.map((v: { date: string; status: string; appointmentId: string }) => [v.date, v.status, v.appointmentId])).toEqual([
      [plusDays(today, 1), "booked", series],
      [plusDays(today, 8), "skipped", series],
      [plusDays(today, 15), "booked", series],
      [plusDays(today, 22), "booked", series],
      [plusDays(today, 30), "cancelled", cancelled],
    ]);
    expect(body.upcoming[0].repeats).toMatch(/\w/);
    expect(body.past.map((v: { date: string; status: string; appointmentId: string }) => [v.date, v.status, v.appointmentId])).toEqual([
      [plusDays(today, -14), "no_show", missed],
      [plusDays(today, -21), "past", plain],
    ]);
    expect(body.more).toBe(false);
    // Ids only in the activity log.
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'client.visits_view'", [t.businessId])).rows;
    expect(audit).toEqual([{ resource_id: jamie, metadata: { count: 7 } }]);
    expect(JSON.stringify(audit)).not.toMatch(/Jamie/);
  });

  it("lists a never-ending series up to a year ahead", async () => {
    const t = await setup();
    const jamie = await t.addClient("Jamie Rivera");
    await t.book(jamie, plusDays(todayUtc(), 1), { freq: "weekly", interval: 1, weekdays: [new Date(`${plusDays(todayUtc(), 1)}T00:00:00Z`).getUTCDay()], end: { type: "never" } });
    const body = (await t.as("GET", `/clients/${jamie}/visits`)).json();
    expect(body.upcoming.length).toBeGreaterThanOrEqual(52);
    expect(body.upcoming.length).toBeLessThanOrEqual(53);
    expect(body.upcoming.at(-1).date <= plusDays(todayUtc(), 365)).toBe(true);
  });

  it("is only for people who may see the client", async () => {
    const t = await setup();
    const jamie = await t.addClient("Jamie Rivera");
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    // Another provider's client (not shared with them) reads as not found.
    expect((await t.req(staff.cookie)("GET", `/clients/${jamie}/visits`)).statusCode).toBe(404);
    const acct = await signUp(app);
    const acctId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: acct.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [t.businessId, acctId]);
    expect((await t.req(acct.cookie)("GET", `/clients/${jamie}/visits`)).statusCode).toBe(403);
    // Another business can't reach it.
    const other = await setup();
    expect((await other.as("GET", `/clients/${jamie}/visits`)).statusCode).toBe(404);
    expect((await t.as("GET", "/clients/not-a-uuid/visits")).statusCode).toBe(404);
  });
});
