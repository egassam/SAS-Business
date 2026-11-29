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

const TUE = "2026-12-01";
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekly = (weekdays: number[], interval = 1) => ({ freq: "weekly", interval, weekdays, end: { type: "never" } });

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon" } })).json().id;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const clientId = (await app.inject({ method: "POST", url: `/api/businesses/${businessId}/clients`, headers: { ...H, cookie }, payload: { name: "Jamie Rivera" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const book = (body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `${base}/appointments`, headers: { ...H, cookie }, payload: { staffUserId: ownerId, clientId, startMinute: 600, durationMinutes: 60, ...body } });
  const setHours = (hours: unknown[]) => app.inject({ method: "PUT", url: `${base}/staff/${ownerId}/hours`, headers: { ...H, cookie }, payload: { hours } });
  return { cookie, businessId, ownerId, clientId, base, book, setHours };
}

const nineToFive = (days: number[]) => days.map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 }));

describe("working hours", () => {
  it("with no hours set, any time can be booked", async () => {
    const t = await setup();
    expect((await t.book({ date: TUE, startMinute: 1320 })).statusCode).toBe(201);
  });

  it("refuses bookings outside hours, with a clear reason, unless booked anyway", async () => {
    const t = await setup();
    expect((await t.setHours(nineToFive([1, 2, 3, 4, 5]))).statusCode).toBe(200);
    const late = await t.book({ date: TUE, startMinute: 990 });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: "outside_hours", message: "This staff member works 9:00 AM – 5:00 PM on Tuesdays." });
    expect((await t.book({ date: plusDays(TUE, 4), startMinute: 600 })).json().message).toBe("This staff member does not work on Saturdays.");
    expect((await t.book({ date: TUE, startMinute: 990, allowOutsideHours: true })).statusCode).toBe(201);
  });

  it("checks every day a repeating series can land on", async () => {
    const t = await setup();
    await t.setHours(nineToFive([1, 2, 3, 4, 5]));
    expect((await t.book({ date: TUE, recurrence: weekly([2, 4]) })).statusCode).toBe(201);
    const monthly = await t.book({ date: plusDays(TUE, 1), startMinute: 720, recurrence: { freq: "monthly", interval: 1, monthlyBy: "dayOfMonth", end: { type: "never" } } });
    expect(monthly.statusCode).toBe(409);
    expect(monthly.json().error).toBe("outside_hours"); // the 2nd of the month falls on weekends too
  });

  it("never lets 'book anyway' get past a double-booking", async () => {
    const t = await setup();
    await t.book({ date: TUE, recurrence: weekly([2]) });
    const res = await t.book({ date: plusDays(TUE, 700), allowOutsideHours: true });
    expect(res.json().error).toBe("conflict");
  });

  it("only owners and admins can change someone else's hours", async () => {
    const t = await setup();
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    const own = await app.inject({ method: "PUT", url: `${t.base}/staff/${staffId}/hours`, headers: { ...H, cookie: staff.cookie }, payload: { hours: nineToFive([1]) } });
    expect(own.statusCode).toBe(200);
    const others = await app.inject({ method: "PUT", url: `${t.base}/staff/${t.ownerId}/hours`, headers: { ...H, cookie: staff.cookie }, payload: { hours: [] } });
    expect(others.statusCode).toBe(403);
  });

  it("rejects overlapping or backwards hours", async () => {
    const t = await setup();
    expect((await t.setHours([{ weekday: 1, startMinute: 600, endMinute: 540 }])).statusCode).toBe(400);
  });
});

describe("time off", () => {
  it("blocks one-time bookings on those days and lists repeating visits that fall in it", async () => {
    const t = await setup();
    await t.book({ date: TUE, recurrence: weekly([2]) });
    const add = await app.inject({
      method: "POST",
      url: `${t.base}/time-off`,
      headers: { ...H, cookie: t.cookie },
      payload: { userId: t.ownerId, startDate: plusDays(TUE, 13), endDate: plusDays(TUE, 22), label: "Vacation" },
    });
    expect(add.statusCode).toBe(201);
    expect(add.json().affected.map((a: { date: string; clientName: string }) => `${a.date} ${a.clientName}`)).toEqual([
      `${plusDays(TUE, 14)} Jamie Rivera`,
      `${plusDays(TUE, 21)} Jamie Rivera`,
    ]);
    const blocked = await t.book({ date: plusDays(TUE, 15), startMinute: 780 });
    expect(blocked.json().error).toBe("time_off");
    const list = await app.inject({ method: "GET", url: `${t.base}/appointments?from=${plusDays(TUE, 14)}&to=${plusDays(TUE, 14)}`, headers: { cookie: t.cookie } });
    expect(list.json().visits[0].duringTimeOff).toBe(true);
    expect(list.json().timeOff[0]).toMatchObject({ label: "Vacation", userId: t.ownerId });
    // The series itself keeps going after the time off.
    const after = await app.inject({ method: "GET", url: `${t.base}/appointments?from=${plusDays(TUE, 28)}&to=${plusDays(TUE, 28)}`, headers: { cookie: t.cookie } });
    expect(after.json().visits[0].duringTimeOff).toBe(false);
  });

  it("can be removed", async () => {
    const t = await setup();
    const id = (await app.inject({ method: "POST", url: `${t.base}/time-off`, headers: { ...H, cookie: t.cookie }, payload: { userId: t.ownerId, startDate: TUE, endDate: TUE } })).json().id;
    expect((await t.book({ date: TUE })).json().error).toBe("time_off");
    expect((await app.inject({ method: "DELETE", url: `${t.base}/time-off/${id}`, headers: { ...H, cookie: t.cookie } })).statusCode).toBe(200);
    expect((await t.book({ date: TUE })).statusCode).toBe(201);
  });
});
