import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { clockHours } from "../src/routes/time-clock.js";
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

const ago = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Clock Spa", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url = "", payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}/time-clock${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const staff = await signUp(app);
  const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'front_desk')", [businessId, staffId]);
  return { businessId, owner: as(cookie), staff: as(staff.cookie), staffId, stranger: as((await signUp(app)).cookie) };
}

describe("time clock", () => {
  it("clocks in and out with breaks, only once it's on, and only once at a time", async () => {
    const t = await setup();
    const tap = async (action: string) => t.staff("POST", "", { action });
    expect((await tap("in")).json().error).toBe("clock_off");
    expect((await t.staff("PUT", `/people/${t.staffId}`, { on: true })).statusCode).toBe(403);
    expect((await t.owner("PUT", `/people/${t.staffId}`, { on: true })).statusCode).toBe(200);
    expect((await tap("out")).json().error).toBe("not_in");
    const both = await Promise.all([tap("in"), tap("in")]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await tap("end_break")).json().error).toBe("not_on_break");
    expect((await tap("unpaid_break")).json().current.break.paid).toBe(false);
    expect((await tap("paid_break")).json().error).toBe("on_break");
    expect((await tap("end_break")).json().current.break).toBeNull();
    await tap("paid_break");
    // Turned off while clocked in: they can still clock out, which ends the break too.
    await t.owner("PUT", `/people/${t.staffId}`, { on: false });
    expect((await t.staff("GET")).json()).toMatchObject({ on: true, manages: false });
    expect((await tap("out")).json()).toMatchObject({ on: false, current: null });
    expect((await db.query("SELECT 1 FROM time_breaks b JOIN time_entries e ON e.id = b.entry_id WHERE e.business_id = $1 AND b.ended_at IS NULL", [t.businessId])).rowCount).toBe(0);
    expect((await t.stranger("GET")).statusCode).toBe(404);
    const actions = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'time_clock.%' ORDER BY seq", [t.businessId])).rows.map((r) => r.action);
    expect(actions).toEqual(["time_clock.person_update", "time_clock.in", "time_clock.unpaid_break", "time_clock.end_break", "time_clock.paid_break", "time_clock.person_update", "time_clock.out"]);
  });

  it("an owner adds, fixes and removes shifts; what was first clocked is kept; staff see only their own", async () => {
    const t = await setup();
    const body = { date: ago(3), startMinute: 540, endMinute: 1020, unpaidBreakMinutes: 30 };
    expect((await t.staff("POST", "/shifts", { userId: t.staffId, ...body })).statusCode).toBe(403);
    const id = (await t.owner("POST", "/shifts", { userId: t.staffId, ...body })).json().id as string;
    expect((await t.owner("POST", "/shifts", { userId: t.staffId, ...body, startMinute: 960, endMinute: 1080 })).json().error).toBe("overlap");
    expect((await t.owner("POST", "/shifts", { userId: t.staffId, ...body, date: ago(-2) })).json().message).toMatch(/future/);
    expect((await t.owner("POST", "/shifts", { userId: t.staffId, ...body, date: ago(5), unpaidBreakMinutes: 480 })).statusCode).toBe(400);
    const range = `?from=${ago(3)}&to=${ago(0)}`;
    const own = (await t.staff("GET", `/hours${range}`)).json().people;
    expect(own).toMatchObject([{ userId: t.staffId, regular: 7.5, overtime: 0, shifts: [{ changed: true }] }]);
    expect((await t.staff("GET", `/hours${range}&all=true`)).statusCode).toBe(403);
    expect((await t.owner("GET", `/hours${range}&all=true`)).json().people).toHaveLength(2);
    // Overnight: the end is the next day.
    expect((await t.owner("PUT", `/shifts/${id}`, { ...body, startMinute: 1320, endMinute: 120, unpaidBreakMinutes: 0 })).statusCode).toBe(200);
    expect((await t.staff("GET", `/hours${range}`)).json().people[0].regular).toBe(4);
    const row = (await db.query("SELECT before_change FROM time_entries WHERE id = $1", [id])).rows[0];
    expect(row.before_change.startedAt).toContain("T09:00:00");
    expect((await t.staff("DELETE", `/shifts/${id}`)).statusCode).toBe(403);
    expect((await t.owner("DELETE", `/shifts/${id}`)).statusCode).toBe(200);
    expect((await t.staff("GET", `/hours${range}`)).json().people[0]).toMatchObject({ regular: 0, shifts: [] });
    expect((await db.query("SELECT 1 FROM time_entries WHERE id = $1", [id])).rowCount).toBe(1);
  });

  it("gives payroll the finished shifts, with overtime", async () => {
    const t = await setup();
    // Sunday to Saturday of a week that's over: 5 shifts of 9 hours.
    const sunday = new Date(Date.now() - (new Date().getUTCDay() + 7) * 86400_000).toISOString().slice(0, 10);
    const d = (n: number) => new Date(Date.parse(sunday) + n * 86400_000).toISOString().slice(0, 10);
    for (let i = 1; i <= 5; i++) expect((await t.owner("POST", "/shifts", { userId: t.staffId, date: d(i), startMinute: 480, endMinute: 1020 })).statusCode).toBe(201);
    expect(await clockHours(db, t.businessId, t.staffId, d(0), d(6))).toEqual({ hours: 40, overtimeHours: 5 });
    expect(await clockHours(db, t.businessId, null, d(0), d(6))).toBeNull();
    expect(await clockHours(db, t.businessId, t.staffId, ago(400), ago(390))).toBeNull();
  });
});
