import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { shareClient, H, setupApp, signUp } from "./helpers.js";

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

describe("changing a visit's service, length and who it's with while moving it (owner, 2026-12-25)", () => {
  type Full = { appointmentId: string; date: string; startMinute: number; durationMinutes: number; serviceId: string | null; staffUserId: string; repeating: boolean; saleId: string | null; note: { id: string } | null };
  const full = async (ctx: Ctx, from: string, to = from) => (await visits(ctx, from, to)) as unknown as Full[];
  const post = (ctx: Ctx, url: string, payload: object) => app.inject({ method: "POST", url: `/api/businesses/${ctx.businessId}${url}`, headers: { ...H, cookie: ctx.cookie }, payload });
  const service = async (ctx: Ctx, name: string, durationMinutes: number) => (await post(ctx, "/services", { name, durationMinutes, priceCents: durationMinutes * 100 })).json().id as string;

  it("moves to a longer service in one step, and only if the longer time is free", async () => {
    const ctx = await setup();
    const [short, long] = [await service(ctx, "One hour", 60), await service(ctx, "Ninety", 90)];
    const id = (await book(ctx, { date: TUE, serviceId: short })).json().id;
    const other = await addClient(ctx, "Morgan Lee");
    await book(ctx, { clientId: other, date: plusDays(TUE, 1), startMinute: 720 });
    // 11:00 for an hour fits before the noon visit; 90 minutes doesn't, and nothing changes.
    const clash = await post(ctx, `/appointments/${id}/move`, { date: TUE, newDate: plusDays(TUE, 1), newStartMinute: 660, serviceId: long, durationMinutes: 90 });
    expect(clash.statusCode).toBe(409);
    expect(await full(ctx, TUE)).toMatchObject([{ serviceId: short, durationMinutes: 60, startMinute: 600 }]);
    const ok = await post(ctx, `/appointments/${id}/move`, { date: TUE, newDate: plusDays(TUE, 1), newStartMinute: 600, serviceId: long, durationMinutes: 90 });
    expect(ok.statusCode).toBe(201);
    expect(await full(ctx, TUE)).toHaveLength(0);
    expect((await full(ctx, plusDays(TUE, 1)))[0]).toMatchObject({ serviceId: long, durationMinutes: 90, startMinute: 600, staffUserId: ctx.ownerId });
    // Another business's service is refused.
    const theirs = await service(await setup(), "Not ours", 30);
    expect((await post(ctx, `/appointments/${ok.json().id}/move`, { date: plusDays(TUE, 1), newDate: plusDays(TUE, 1), newStartMinute: 600, serviceId: theirs })).statusCode).toBe(400);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'appointment.move_visit' AND business_id = $1", [ctx.businessId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ serviceChanged: true, lengthChanged: true, staffChanged: false });
  });

  it("the same day: the visit's receipt stays with it, for one visit and for one of a series", async () => {
    const ctx = await setup();
    const long = await service(ctx, "Ninety", 90);
    const sale = async (appointmentId: string, date: string) =>
      db.query(
        `INSERT INTO sales (business_id, receipt_number, client_id, appointment_id, visit_date, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
         VALUES ($1, (SELECT COALESCE(MAX(receipt_number),0)+1 FROM sales WHERE business_id = $1), $2, $3, $4, $4, 0,0,0,0,0,0,0,0, $5)`,
        [ctx.businessId, ctx.clientId, appointmentId, date, ctx.ownerId],
      );
    const single = (await book(ctx, { date: TUE })).json().id;
    await sale(single, TUE);
    const r = await post(ctx, `/appointments/${single}/move`, { date: TUE, newDate: TUE, newStartMinute: 630, serviceId: long, durationMinutes: 90 });
    expect(r.json().id).toBe(single);
    const [v] = await full(ctx, TUE);
    expect(v).toMatchObject({ startMinute: 630, durationMinutes: 90, serviceId: long });
    expect(v!.saleId).toBeTruthy();

    const day = plusDays(TUE, 8);
    const series = (await book(ctx, { date: plusDays(TUE, 1), recurrence: weekly([3]) })).json().id;
    await sale(series, day);
    expect((await post(ctx, `/appointments/${series}/move`, { date: day, newDate: day, newStartMinute: 600, serviceId: long, durationMinutes: 90 })).statusCode).toBe(201);
    const shown = await full(ctx, plusDays(TUE, 1), plusDays(TUE, 15));
    expect(shown.map((x) => `${x.date} ${x.durationMinutes}`)).toEqual([`${plusDays(TUE, 1)} 60`, `${day} 90`, `${plusDays(TUE, 15)} 60`]);
    expect(shown[1]!.saleId).toBeTruthy();
  });

  it("a series changes service from a date on", async () => {
    const ctx = await setup();
    const long = await service(ctx, "Ninety", 90);
    const id = (await book(ctx, { date: TUE, recurrence: weekly([2]) })).json().id;
    expect((await post(ctx, `/appointments/${id}/change-from`, { fromDate: plusDays(TUE, 7), startMinute: 600, durationMinutes: 90, serviceId: long, staffUserId: ctx.ownerId })).statusCode).toBe(201);
    expect((await full(ctx, TUE, plusDays(TUE, 14))).map((x) => [x.durationMinutes, x.serviceId])).toEqual([[60, null], [90, long], [90, long]]);
  });

  it("gives the visit to someone else, only if the client agreed to share with them and they're free", async () => {
    const ctx = await setup();
    const { cookie } = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [ctx.businessId, staffId]);
    const id = (await book(ctx, { date: TUE })).json().id;
    const give = () => post(ctx, `/appointments/${id}/move`, { date: TUE, newDate: TUE, newStartMinute: 600, staffUserId: staffId });
    expect((await give()).json().error).toBe("client_not_shared");
    const series = (await book(ctx, { date: plusDays(TUE, 1), recurrence: weekly([3]) })).json().id;
    expect((await post(ctx, `/appointments/${series}/change-from`, { fromDate: plusDays(TUE, 8), startMinute: 600, durationMinutes: 60, staffUserId: staffId })).json().error).toBe("client_not_shared");
    expect((await full(ctx, TUE))[0]!.staffUserId).toBe(ctx.ownerId);
    await shareClient(app, ctx.cookie, ctx.businessId, ctx.clientId, [staffId]);
    expect((await give()).statusCode).toBe(201);
    expect((await full(ctx, TUE))[0]!.staffUserId).toBe(staffId);
  });
});
