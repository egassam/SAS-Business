import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { shareClient, H, setupApp, signUp, turnOnTwoStep } from "./helpers.js";

let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const TUE = "2026-12-01"; // a Tuesday
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekly = (weekdays: number[], interval = 1, end: object = { type: "never" }) => ({ freq: "weekly", interval, weekdays, end });

interface Ctx {
  cookie: string;
  businessId: string;
  ownerId: string;
  clientId: string;
}

async function setup(templateId = "salon"): Promise<Ctx> {
  const { cookie } = await signUp(app);
  const biz = await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Test Practice", templateId, timezone: "America/Chicago" } });
  const businessId = biz.json().id as string;
  if (biz.json().healthcare) {
    await turnOnTwoStep(app, cookie);
  }
  const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
  const clientId = await addClient({ cookie, businessId } as Ctx, "Jamie Rivera");
  return { cookie, businessId, ownerId: me.json().user.id, clientId };
}

async function addClient(ctx: Pick<Ctx, "cookie" | "businessId">, name: string, phone = "555-010-0000") {
  const res = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/clients`, headers: { ...H, cookie: ctx.cookie }, payload: { name, phone } });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

function book(ctx: Ctx, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/businesses/${ctx.businessId}/appointments`,
    headers: { ...H, cookie: ctx.cookie },
    payload: { staffUserId: ctx.ownerId, clientId: ctx.clientId, startMinute: 600, durationMinutes: 60, recurrence: null, ...body },
  });
}

async function visits(ctx: Ctx, from: string, to: string) {
  const res = await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/appointments?from=${from}&to=${to}`, headers: { cookie: ctx.cookie } });
  expect(res.statusCode).toBe(200);
  return res.json().visits as Array<{ appointmentId: string; date: string; startMinute: number; clientName: string; repeating: boolean; summary: string }>;
}

describe("massage practice setup", () => {
  it("starts with 30, 60 and 90 minute services", async () => {
    const ctx = await setup("massage");
    const res = await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/services`, headers: { cookie: ctx.cookie } });
    expect(res.json().services.map((s: { durationMinutes: number }) => s.durationMinutes)).toEqual([30, 60, 90]);
  });

  it("adds a suggested or custom service with who does it, and lists what the team does", async () => {
    const ctx = await setup("massage");
    const url = `/api/businesses/${ctx.businessId}/services`;
    const add = (payload: object) => app.inject({ method: "POST", url, headers: { ...H, cookie: ctx.cookie }, payload });
    expect((await add({ name: "Hot stone massage", durationMinutes: 90, priceCents: 13000, specialty: "massage" })).statusCode).toBe(201);
    expect((await add({ name: "My signature ritual", durationMinutes: 75 })).statusCode).toBe(201);
    expect((await add({ name: "Bad", durationMinutes: 60, specialty: "astronaut" })).statusCode).toBe(400);
    const res = (await app.inject({ method: "GET", url, headers: { cookie: ctx.cookie } })).json();
    const byName = Object.fromEntries(res.services.map((s: { name: string }) => [s.name, s]));
    expect(byName["Hot stone massage"]).toMatchObject({ durationMinutes: 90, priceCents: 13000, specialty: "massage" });
    expect(byName["My signature ritual"]).toMatchObject({ durationMinutes: 75, specialty: null });
    expect(res.teamSpecialties).toEqual(["massage"]);
  });
});

describe("clients", () => {
  it("are stored encrypted and listed by name", async () => {
    const ctx = await setup();
    await addClient(ctx, "Avery Stone", "555-222-3333");
    const res = await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/clients`, headers: { cookie: ctx.cookie } });
    expect(res.json().clients.map((c: { name: string }) => c.name)).toEqual(["Avery Stone", "Jamie Rivera"]);
    const raw = JSON.stringify((await db.query("SELECT * FROM clients WHERE business_id = $1", [ctx.businessId])).rows);
    expect(raw).not.toContain("Avery");
    expect(raw).not.toContain("555-222-3333");
  });
});

describe("appointments that repeat forever", () => {
  it("a weekly series with no end is on the calendar 30 years from now", async () => {
    const ctx = await setup();
    const res = await book(ctx, { date: TUE, recurrence: weekly([2]) });
    expect(res.statusCode).toBe(201);
    expect(res.json().summary).toBe("Every week on Tuesday at 10:00 AM, forever");
    const far = await visits(ctx, "2056-11-27", "2056-12-03");
    expect(far).toHaveLength(1);
    expect(far[0]).toMatchObject({ clientName: "Jamie Rivera", repeating: true, startMinute: 600 });
  });

  it("blocks a one-time booking 20 years later that would double-book the series", async () => {
    const ctx = await setup();
    await book(ctx, { date: TUE, recurrence: weekly([2], 2) });
    const sameRhythm = plusDays(TUE, 14 * 520); // 20 years of every-2-weeks
    const other = await addClient(ctx, "Morgan Lee");
    const clash = await book(ctx, { clientId: other, date: sameRhythm, startMinute: 630, durationMinutes: 30 });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().conflicts[0]).toMatchObject({ date: sameRhythm, with: "staff" });
    const offWeek = await book(ctx, { clientId: other, date: plusDays(sameRhythm, 7), startMinute: 630, durationMinutes: 30 });
    expect(offWeek.statusCode).toBe(201);
  });

  it("allows alternating every-2-weeks series in the same slot", async () => {
    const ctx = await setup();
    expect((await book(ctx, { date: TUE, recurrence: weekly([2], 2) })).statusCode).toBe(201);
    const other = await addClient(ctx, "Morgan Lee");
    expect((await book(ctx, { clientId: other, date: plusDays(TUE, 7), recurrence: weekly([2], 2) })).statusCode).toBe(201);
  });

  it("catches series that only collide months later (every 3 weeks vs every 4 weeks)", async () => {
    const ctx = await setup();
    await book(ctx, { date: TUE, recurrence: weekly([2], 3) });
    const other = await addClient(ctx, "Morgan Lee");
    const res = await book(ctx, { clientId: other, date: plusDays(TUE, 7), recurrence: weekly([2], 4) });
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts[0].date).toBe(plusDays(TUE, 63));
  });

  it("a client cannot be booked with two staff members at once", async () => {
    const ctx = await setup();
    const { cookie: staffCookie } = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staffCookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [ctx.businessId, staffId]);
    await book(ctx, { date: TUE, recurrence: weekly([2]) });
    // The other staff member cannot be booked with the client until the client agrees to share.
    expect((await book(ctx, { staffUserId: staffId, date: plusDays(TUE, 700), startMinute: 615 })).json().error).toBe("client_not_shared");
    await shareClient(app, ctx.cookie, ctx.businessId, ctx.clientId, [staffId]);
    const res = await book(ctx, { staffUserId: staffId, date: plusDays(TUE, 700), startMinute: 615 });
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts[0].with).toBe("client");
  });

  it("an organization (a team, owner 2026-12-17) is booked several times at once, each with a different staff member", async () => {
    const ctx = await setup();
    const staff: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { cookie } = await signUp(app);
      const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
      await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [ctx.businessId, id]);
      staff.push(id);
    }
    await shareClient(app, ctx.cookie, ctx.businessId, ctx.clientId, staff);
    const day = plusDays(TUE, 14);
    expect((await book(ctx, { date: day })).statusCode).toBe(201);
    // Switch off: the second visit at the same time is refused, as for any client.
    expect((await book(ctx, { staffUserId: staff[0], date: day, startMinute: 615 })).json().conflicts[0].with).toBe("client");
    const on = await app.inject({ method: "PUT", url: `/api/businesses/${ctx.businessId}/clients/${ctx.clientId}/multi-booking`, headers: { ...H, cookie: ctx.cookie }, payload: { enabled: true } });
    expect(on.json()).toEqual({ enabled: true });
    expect((await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/clients/${ctx.clientId}`, headers: { cookie: ctx.cookie } })).json().multiBooking).toBe(true);
    // Switch on: double and triple booked with different staff.
    expect((await book(ctx, { staffUserId: staff[0], date: day, startMinute: 615 })).statusCode).toBe(201);
    expect((await book(ctx, { staffUserId: staff[1], date: day, startMinute: 600, recurrence: weekly([2]) })).statusCode).toBe(201);
    expect((await visits(ctx, day, day)).length).toBe(3);
    // A staff member is still never double-booked.
    const same = await book(ctx, { staffUserId: staff[0], date: day, startMinute: 630 });
    expect(same.statusCode).toBe(409);
    expect(same.json().conflicts[0].with).toBe("staff");
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'client.multi_booking' AND resource_id = $1", [ctx.clientId])).rows;
    expect(audit).toEqual([{ metadata: { enabled: true } }]);
  });

  it("back-to-back appointments are fine", async () => {
    const ctx = await setup();
    await book(ctx, { date: TUE, recurrence: weekly([2]) });
    const other = await addClient(ctx, "Morgan Lee");
    expect((await book(ctx, { clientId: other, date: TUE, startMinute: 660, recurrence: weekly([2]) })).statusCode).toBe(201);
  });

  it("two people booking the same slot at the same moment cannot both succeed", async () => {
    const ctx = await setup();
    const a = await addClient(ctx, "Client A");
    const b = await addClient(ctx, "Client B");
    const results = await Promise.all([
      book(ctx, { clientId: a, date: TUE, recurrence: weekly([2]) }),
      book(ctx, { clientId: b, date: plusDays(TUE, 70), recurrence: weekly([2]) }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it("cancelling one visit frees that date only; the series keeps going", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const day = plusDays(TUE, 14);
    const cancel = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/cancel`, headers: { ...H, cookie: ctx.cookie }, payload: { date: day } });
    expect(cancel.statusCode).toBe(200);
    const shown = await visits(ctx, TUE, plusDays(TUE, 28));
    expect(shown.map((v) => v.date)).toEqual([TUE, plusDays(TUE, 7), plusDays(TUE, 21), plusDays(TUE, 28)]);
    const other = await addClient(ctx, "Morgan Lee");
    expect((await book(ctx, { clientId: other, date: day })).statusCode).toBe(201);
    expect((await book(ctx, { clientId: other, date: plusDays(day, 7) })).statusCode).toBe(409);
    expect((await visits(ctx, "2040-01-01", "2040-01-31")).length).toBeGreaterThanOrEqual(4);
  });

  it("a series only stops when someone chooses to stop it", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const last = plusDays(TUE, 21);
    const stop = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/stop`, headers: { ...H, cookie: ctx.cookie }, payload: { lastDate: last } });
    expect(stop.statusCode).toBe(200);
    expect((await visits(ctx, TUE, plusDays(TUE, 60))).map((v) => v.date)).toEqual([TUE, plusDays(TUE, 7), plusDays(TUE, 14), last]);
    const other = await addClient(ctx, "Morgan Lee");
    expect((await book(ctx, { clientId: other, date: plusDays(last, 7), recurrence: weekly([2]) })).statusCode).toBe(201);
  });

  it("turns a one-time appointment into one that repeats forever, checking every future date", async () => {
    const ctx = await setup();
    const single = (await book(ctx, { date: TUE })).json().id;
    const other = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: other, date: plusDays(TUE, 7 * 301) }); // an odd week, about 6 years out
    const blocked = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${single}/repeat`, headers: { ...H, cookie: ctx.cookie }, payload: { recurrence: weekly([2]) } });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().conflicts[0].date).toBe(plusDays(TUE, 7 * 301));
    // Every 2 weeks lands on even weeks only, so it misses that booking.
    const ok = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${single}/repeat`, headers: { ...H, cookie: ctx.cookie }, payload: { recurrence: weekly([2], 2) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().summary).toBe("Every 2 weeks on Tuesday at 10:00 AM, forever");
  });

  it("moves one visit without breaking the series", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const day = plusDays(TUE, 7);
    const moved = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/move`, headers: { ...H, cookie: ctx.cookie }, payload: { date: day, newDate: day, newStartMinute: 840 } });
    expect(moved.statusCode).toBe(201);
    const shown = await visits(ctx, TUE, plusDays(TUE, 14));
    expect(shown.map((v) => `${v.date} ${v.startMinute}`)).toEqual([`${TUE} 600`, `${day} 840`, `${plusDays(TUE, 14)} 600`]);
    const intoSeries = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/move`, headers: { ...H, cookie: ctx.cookie }, payload: { date: TUE, newDate: plusDays(TUE, 14), newStartMinute: 630 } });
    expect(intoSeries.statusCode).toBe(409);
    // A failed move leaves the original visit in place.
    expect((await visits(ctx, TUE, TUE)).length).toBe(1);
  });
});

describe("changing a series from a date forward", () => {
  const changeFrom = (ctx: Ctx, id: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/change-from`, headers: { ...H, cookie: ctx.cookie }, payload: body });

  it("moves future visits to a new time, keeps the past, and keeps repeating forever", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const from = plusDays(TUE, 21);
    const res = await changeFrom(ctx, id, { fromDate: from, startMinute: 840, durationMinutes: 90 });
    expect(res.statusCode).toBe(201);
    expect(res.json().summary).toBe("Every week on Tuesday at 2:00 PM, forever");
    const shown = await visits(ctx, TUE, plusDays(TUE, 35));
    expect(shown.map((v) => `${v.date} ${v.startMinute}`)).toEqual([
      `${TUE} 600`, `${plusDays(TUE, 7)} 600`, `${plusDays(TUE, 14)} 600`,
      `${from} 840`, `${plusDays(TUE, 28)} 840`, `${plusDays(TUE, 35)} 840`,
    ]);
    expect((await visits(ctx, "2060-01-01", "2060-01-31")).every((v) => v.startMinute === 840)).toBe(true);
    // The old 10:00 slot is free again in the future.
    const other = await addClient(ctx, "Morgan Lee");
    expect((await book(ctx, { clientId: other, date: plusDays(TUE, 70), recurrence: weekly([2]) })).statusCode).toBe(201);
  });

  it("changes the pattern too, for example from weekly to every 2 weeks on Thursday", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const thu = plusDays(TUE, 16);
    const res = await changeFrom(ctx, id, { fromDate: thu, startMinute: 600, durationMinutes: 60, recurrence: weekly([4], 2) });
    expect(res.json().summary).toBe("Every 2 weeks on Thursday at 10:00 AM, forever");
    expect((await visits(ctx, plusDays(TUE, 14), plusDays(TUE, 45))).map((v) => v.date)).toEqual([plusDays(TUE, 14), thu, plusDays(thu, 14), plusDays(thu, 28)]);
  });

  it("a series of N visits keeps only the visits still to come", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2], 1, { type: "count", count: 6 }) })).json().id;
    await changeFrom(ctx, id, { fromDate: plusDays(TUE, 14), startMinute: 720, durationMinutes: 60 });
    const shown = await visits(ctx, TUE, plusDays(TUE, 60));
    expect(shown).toHaveLength(6);
    expect(shown.filter((v) => v.startMinute === 720)).toHaveLength(4);
  });

  it("refuses a change that would double-book, and leaves the series untouched", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const other = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: other, date: plusDays(TUE, 7 * 200), startMinute: 840 });
    const res = await changeFrom(ctx, id, { fromDate: plusDays(TUE, 21), startMinute: 840, durationMinutes: 60 });
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts[0].date).toBe(plusDays(TUE, 7 * 200));
    const shown = await visits(ctx, plusDays(TUE, 21), plusDays(TUE, 35));
    expect(shown.every((v) => v.startMinute === 600)).toBe(true);
    expect(shown).toHaveLength(3);
  });

  it("changing from the first visit replaces the whole series and keeps cancelled visits cancelled", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/appointments/${id}/cancel`, headers: { ...H, cookie: ctx.cookie }, payload: { date: plusDays(TUE, 7) } });
    const res = await changeFrom(ctx, id, { fromDate: TUE, startMinute: 660, durationMinutes: 60 });
    expect(res.statusCode).toBe(201);
    expect((await visits(ctx, TUE, plusDays(TUE, 14))).map((v) => `${v.date} ${v.startMinute}`)).toEqual([`${TUE} 660`, `${plusDays(TUE, 14)} 660`]);
  });
});

describe("access and privacy", () => {
  it("another business cannot see or change appointments", async () => {
    const ctx = await setup();
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    const other = await setup();
    const res = await app.inject({ method: "POST", url: `/api/businesses/${other.businessId}/appointments/${id}/stop`, headers: { ...H, cookie: other.cookie }, payload: { lastDate: TUE } });
    expect(res.statusCode).toBe(404);
    const cross = await book(other, { clientId: ctx.clientId, date: TUE });
    expect(cross.statusCode).toBe(400);
  });

  it("bookkeepers cannot see the schedule", async () => {
    const ctx = await setup();
    const { cookie } = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [ctx.businessId, id]);
    const res = await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/appointments?from=${TUE}&to=${TUE}`, headers: { cookie } });
    expect(res.statusCode).toBe(403);
  });

  it("limits calendar requests to about two months", async () => {
    const ctx = await setup();
    const res = await app.inject({ method: "GET", url: `/api/businesses/${ctx.businessId}/appointments?from=2026-01-01&to=2026-06-01`, headers: { cookie: ctx.cookie } });
    expect(res.statusCode).toBe(400);
  });

  it("audit entries never contain client names", async () => {
    const ctx = await setup();
    await book(ctx, { date: TUE, recurrence: weekly([2]) });
    await visits(ctx, TUE, TUE);
    const { rows } = await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1", [ctx.businessId]);
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["client.create", "appointment.create", "appointment.list"]));
    expect(JSON.stringify(rows)).not.toContain("Jamie");
  });
});

describe("importing clients", () => {
  it("adds a list at once, skipping names that already exist or repeat", async () => {
    const ctx = await setup(); // already has Jamie Rivera
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${ctx.businessId}/clients/import`,
      headers: { ...H, cookie: ctx.cookie },
      payload: { clients: [{ name: "jamie  rivera" }, { name: "Avery Stone", phone: "555-010-3333", email: "avery@example.com" }, { name: "Avery Stone" }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().created.map((c: { name: string }) => c.name)).toEqual(["Avery Stone"]);
    expect(res.json().skipped).toEqual(["jamie  rivera", "Avery Stone"]);
    const { rows } = await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action = 'client.import'", [ctx.businessId]);
    expect(rows[0].metadata).toEqual({ created: 1, skipped: 2, filled: 0, forOther: false });
    expect(JSON.stringify(rows)).not.toContain("Avery");
  });

  it("rejects bad emails in the list", async () => {
    const ctx = await setup();
    const res = await app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}/clients/import`, headers: { ...H, cookie: ctx.cookie }, payload: { clients: [{ name: "X", email: "not-an-email" }] } });
    expect(res.statusCode).toBe(400);
  });
});

describe("booking a series with dates already skipped (imports)", () => {
  it("does not count skipped dates as taken", async () => {
    const ctx = await setup();
    const other = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: other, date: plusDays(TUE, 7) });
    expect((await book(ctx, { date: TUE, recurrence: weekly([2]) })).statusCode).toBe(409);
    const res = await book(ctx, { date: TUE, recurrence: weekly([2]), skipDates: [plusDays(TUE, 7)] });
    expect(res.statusCode).toBe(201);
    expect((await visits(ctx, TUE, plusDays(TUE, 14))).filter((v) => v.clientName === "Jamie Rivera").map((v) => v.date)).toEqual([TUE, plusDays(TUE, 14)]);
  });
});

describe("calendar import in one request", () => {
  it("books each appointment with the usual checks and reports each result", async () => {
    const ctx = await setup();
    const other = await addClient(ctx, "Morgan Lee");
    const base = { staffUserId: ctx.ownerId, startMinute: 600, durationMinutes: 60, allowOutsideHours: true };
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${ctx.businessId}/appointments/import`,
      headers: { ...H, cookie: ctx.cookie },
      payload: {
        items: [
          { ...base, clientId: ctx.clientId, date: TUE, recurrence: weekly([2]) },
          { ...base, clientId: other, date: plusDays(TUE, 70), startMinute: 630 },
          { ...base, clientId: other, date: "not a date" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const r = res.json().results;
    expect(r[0].ok).toBe(true);
    expect(r[1]).toMatchObject({ ok: false, error: "conflict" });
    expect(r[1].conflicts[0].date).toBe(plusDays(TUE, 70));
    expect(r[2]).toMatchObject({ ok: false, error: "invalid_input" });
  });
});

describe("no-shows, late cancellations and client contact from a visit", () => {
  // Real dates around today (Chicago), so "today or earlier" can be checked.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const past = plusDays(today, -14);
  const future = plusDays(today, 14);
  const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const post = (ctx: Ctx, url: string, payload: object, cookie = ctx.cookie) =>
    app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}${url}`, headers: { ...H, cookie }, payload });

  it("marks a past visit as a no-show (it stays on the schedule) and can take the mark off", async () => {
    const t = await setup();
    const id = (await book(t, { date: past, recurrence: weekly([weekdayOf(past)]) })).json().id as string;
    const res = await post(t, `/appointments/${id}/no-show`, { date: past, noShow: true });
    expect(res.statusCode).toBe(200);
    let list = await visits(t, past, plusDays(past, 7));
    expect(list.find((v: { date: string }) => v.date === past)).toMatchObject({ noShow: true });
    expect(list.find((v: { date: string }) => v.date === plusDays(past, 7))).toMatchObject({ noShow: false });
    // Future visits cannot be no-shows yet.
    expect((await post(t, `/appointments/${id}/no-show`, { date: future, noShow: true })).statusCode).toBe(400);
    // A date with no visit is refused.
    expect((await post(t, `/appointments/${id}/no-show`, { date: plusDays(past, 1), noShow: true })).statusCode).toBe(400);
    const detail = await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/clients/${t.clientId}`, headers: { cookie: t.cookie } });
    expect(detail.json()).toMatchObject({ noShows: [past], lateCancels: [] });
    expect((await post(t, `/appointments/${id}/no-show`, { date: past, noShow: false })).statusCode).toBe(200);
    list = await visits(t, past, past);
    expect(list[0]).toMatchObject({ noShow: false });
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE resource_id = $1 ORDER BY seq", [id])).rows.map((r) => r.action);
    expect(audit).toEqual(expect.arrayContaining(["appointment.no_show", "appointment.no_show_undo"]));
  });

  it("a late cancellation cancels only that visit and is kept on the client's record", async () => {
    const t = await setup();
    const id = (await book(t, { date: future, recurrence: weekly([weekdayOf(future)]) })).json().id as string;
    expect((await post(t, `/appointments/${id}/cancel`, { date: future, late: true })).statusCode).toBe(200);
    const list = await visits(t, future, plusDays(future, 7));
    expect(list.map((v: { date: string }) => v.date)).toEqual([plusDays(future, 7)]);
    const detail = await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/clients/${t.clientId}`, headers: { cookie: t.cookie } });
    expect(detail.json()).toMatchObject({ noShows: [], lateCancels: [future] });
    // A plain cancel records nothing.
    expect((await post(t, `/appointments/${id}/cancel`, { date: plusDays(future, 7) })).statusCode).toBe(200);
    const again = await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/clients/${t.clientId}`, headers: { cookie: t.cookie } });
    expect(again.json().lateCancels).toEqual([future]);
    const meta = (await db.query("SELECT metadata FROM audit_events WHERE resource_id = $1 AND action = 'appointment.cancel_visit' ORDER BY seq", [id])).rows.map((r) => r.metadata);
    const none = { depositKeptCents: 0, depositRefundedCents: 0 };
    expect(meta).toEqual([{ date: future, late: true, feeCents: 0, ...none }, { date: plusDays(future, 7), late: false, feeCents: 0, ...none }]);
  });

  it("shows a client's phone and email only to people allowed to see client details, and audits it", async () => {
    const t = await setup();
    const res = await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/clients/${t.clientId}/contact`, headers: { cookie: t.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ phone: "555-010-0000", email: "" });
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'client.contact_view' AND resource_id = $1", [t.clientId])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].metadata ?? {})).not.toContain("555");
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [t.businessId, uid]);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/clients/${t.clientId}/contact`, headers: { cookie: u.cookie } })).statusCode).toBe(403);
    const other = await setup();
    expect((await app.inject({ method: "GET", url: `/api/businesses/${other.businessId}/clients/${t.clientId}/contact`, headers: { cookie: other.cookie } })).statusCode).toBe(404);
  });
});

describe("loading only appointments that can fall in the dates asked for", () => {
  it("skips finished appointments but keeps every visit that can still happen, including past midnight", async () => {
    const t = await setup();
    const ids = {
      oldOneTime: (await book(t, { date: "2020-03-03" })).json().id,
      endedSeries: (await book(t, { date: "2020-03-04", startMinute: 720, recurrence: weekly([3], 1, { type: "until", date: "2021-06-30" }) })).json().id,
      countSeries: (await book(t, { date: "2020-03-05", startMinute: 780, recurrence: weekly([4], 1, { type: "count", count: 3 }) })).json().id,
      forever: (await book(t, { date: "2020-03-06", startMinute: 840, recurrence: weekly([5]) })).json().id,
      lateEvening: (await book(t, { date: "2026-12-31", startMinute: 1380, durationMinutes: 120 })).json().id,
    };
    for (const id of Object.values(ids)) expect(id).toBeTruthy();

    // The SQL filter itself: rows that can have a visit on or after 2026-12-01 (from the day before).
    const { mayOccurOnOrAfter } = await import("../src/appointment-range.js");
    const kept = (await db.query(`SELECT id FROM appointments WHERE business_id = $1 AND ${mayOccurOnOrAfter("", 2)}`, [t.businessId, "2026-11-30"])).rows.map((r) => r.id);
    expect(kept.sort()).toEqual([ids.countSeries, ids.forever, ids.lateEvening].sort());

    // The schedule still shows the never-ending series years later, and nothing that ended.
    const week = await visits(t, "2026-12-01", "2026-12-07");
    expect(week.map((v: { appointmentId: string }) => v.appointmentId)).toEqual([ids.forever]);
    // Old dates still show old visits.
    const old = await visits(t, "2020-03-01", "2020-03-07");
    expect(old.map((v: { appointmentId: string }) => v.appointmentId).sort()).toEqual([ids.oldOneTime, ids.endedSeries, ids.countSeries, ids.forever].sort());

    // A visit that starts the evening before still blocks the early hours of the next day.
    const res = await book(t, { date: "2027-01-01", startMinute: 30, durationMinutes: 30 });
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts[0].date).toBe("2027-01-01");
    // The never-ending series still blocks double-booking decades later.
    const later = await book(t, { date: "2056-12-01", startMinute: 840 }); // a Friday
    expect(later.statusCode).toBe(409);
  });
});

describe("booking forever around clashes: skip the dates that don't work, book the rest", () => {
  it("lists every clashing date, then books the series with just those dates skipped", async () => {
    const ctx = await setup();
    const morgan = await addClient(ctx, "Morgan Lee");
    const taken = [plusDays(TUE, 14), plusDays(TUE, 7 * 52), plusDays(TUE, 7 * 300)];
    for (const d of taken) expect((await book(ctx, { clientId: morgan, date: d })).statusCode).toBe(201);
    // A series that ends also clashes, on its own dates only.
    expect((await book(ctx, { clientId: morgan, date: plusDays(TUE, 70), recurrence: weekly([2], 1, { type: "count", count: 2 }) })).statusCode).toBe(201);

    const blocked = await book(ctx, { date: TUE, recurrence: weekly([2]) });
    expect(blocked.statusCode).toBe(409);
    const skip = blocked.json().skip;
    expect(skip).toEqual({ possible: true, dates: [...taken, plusDays(TUE, 70), plusDays(TUE, 77)].sort(), forever: [], tooMany: false });

    const ok = await book(ctx, { date: TUE, recurrence: weekly([2]), skipDates: skip.dates });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().skippedDates).toEqual(skip.dates);
    // The weeks around a skipped date are still booked; the skipped one shows only Morgan.
    const around = await visits(ctx, plusDays(TUE, 7), plusDays(TUE, 21));
    expect(around.map((v) => `${v.date} ${v.clientName}`)).toEqual([`${plusDays(TUE, 7)} Jamie Rivera`, `${plusDays(TUE, 14)} Morgan Lee`, `${plusDays(TUE, 21)} Jamie Rivera`]);
    expect((await visits(ctx, plusDays(TUE, 7 * 1000), plusDays(TUE, 7 * 1000))).length).toBe(1);
  });

  it("can't skip a clash with another never-ending series: it says so", async () => {
    const ctx = await setup();
    const morgan = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: morgan, date: plusDays(TUE, 7), recurrence: weekly([2], 2) });
    const blocked = await book(ctx, { date: TUE, recurrence: weekly([2]) });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().skip).toMatchObject({ possible: false, forever: [{ date: plusDays(TUE, 7), with: "staff" }] });
    // Sending the dates anyway still can't double-book.
    expect((await book(ctx, { date: TUE, recurrence: weekly([2]), skipDates: [plusDays(TUE, 7), plusDays(TUE, 21)] })).statusCode).toBe(409);
  });

  it("one-time bookings get no skip offer", async () => {
    const ctx = await setup();
    await book(ctx, { date: TUE });
    const morgan = await addClient(ctx, "Morgan Lee");
    const r = await book(ctx, { clientId: morgan, date: TUE });
    expect(r.statusCode).toBe(409);
    expect(r.json().skip).toBeUndefined();
  });

  it("Repeat forever on an existing visit skips the clashing dates too", async () => {
    const ctx = await setup();
    const single = (await book(ctx, { date: TUE })).json().id;
    const morgan = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: morgan, date: plusDays(TUE, 7 * 301) });
    const url = `/api/businesses/${ctx.businessId}/appointments/${single}/repeat`;
    const blocked = await app.inject({ method: "POST", url, headers: { ...H, cookie: ctx.cookie }, payload: { recurrence: weekly([2]) } });
    expect(blocked.json().skip).toMatchObject({ possible: true, dates: [plusDays(TUE, 7 * 301)] });
    const ok = await app.inject({ method: "POST", url, headers: { ...H, cookie: ctx.cookie }, payload: { recurrence: weekly([2]), skipDates: blocked.json().skip.dates } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().skippedDates).toEqual([plusDays(TUE, 7 * 301)]);
    expect((await visits(ctx, plusDays(TUE, 7 * 300), plusDays(TUE, 7 * 302))).map((v) => v.clientName)).toEqual(["Jamie Rivera", "Morgan Lee", "Jamie Rivera"]);
  });
});
