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

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id as string;
  const otherClient = (await req("POST", "/clients", { name: "Alex Kim" })).json().id as string;
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const settings = (fees: { noShowFeeCents?: number; lateCancelFeeCents?: number; lateCancelHours?: number; lateCancelFullPrice?: boolean; noShowFullPrice?: boolean }) =>
    req("PUT", "/pos/settings", { taxRateBps: 825, venmoUsername: "", cashtag: "", ...fees });
  const bookPast = async (daysAgo: number, cid = clientId) =>
    (await req("POST", "/appointments", { staffUserId: ownerId, clientId: cid, date: plusDays(today(), -daysAgo), startMinute: 600 + daysAgo, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id as string;
  const fees = async (cid = clientId) => (await req("GET", `/clients/${cid}/fees`)).json().fees as Array<{ id: string; kind: string; date: string; cents: number }>;
  const payFee = (fee: { id: string; cents: number }, opts: { clientId?: string; cents?: number; discountCents?: number; taxable?: boolean } = {}) => {
    const amount = (opts.cents ?? fee.cents) - (opts.discountCents ?? 0);
    return req("POST", "/sales", {
      clientId: opts.clientId ?? clientId,
      lines: [{ kind: "fee", name: "No-show fee", unitCents: opts.cents ?? fee.cents, quantity: 1, taxable: opts.taxable ?? false, discountCents: opts.discountCents, visitOutcomeId: fee.id }],
      payments: [{ method: "cash", amountCents: amount }],
    });
  };
  return { cookie, businessId, ownerId, req, clientId, otherClient, member, settings, bookPast, fees, payFee };
}

describe("no-show and late-cancel fees", () => {
  it("saves the fee settings", async () => {
    const t = await setup();
    expect((await t.req("GET", "/pos/settings")).json()).toMatchObject({ noShowFeeCents: 0, lateCancelFeeCents: 0, lateCancelHours: 24 });
    expect((await t.settings({ noShowFeeCents: 4000, lateCancelFeeCents: 2500, lateCancelHours: 48 })).statusCode).toBe(200);
    expect((await t.req("GET", "/pos/settings")).json()).toMatchObject({ noShowFeeCents: 4000, lateCancelFeeCents: 2500, lateCancelHours: 48, taxRateBps: 825 });
  });

  it("a no-show records the fee as owed; it is paid once at checkout, never taxed, and shows in profit and loss", async () => {
    const t = await setup();
    await t.settings({ noShowFeeCents: 4000 });
    const appt = await t.bookPast(2);
    const mark = await t.req("POST", `/appointments/${appt}/no-show`, { date: plusDays(today(), -2), noShow: true });
    expect(mark.json()).toEqual({ ok: true, feeCents: 4000, depositKeptCents: 0, depositRefundedCents: 0, depositRefundFailed: false });
    const visit = (await t.req("GET", `/appointments?from=${plusDays(today(), -2)}&to=${plusDays(today(), -2)}`)).json().visits[0];
    expect(visit.noShowFee).toMatchObject({ feeCents: 4000, feeStatus: "owed" });
    const [fee] = await t.fees();
    expect(fee).toMatchObject({ kind: "no_show", date: plusDays(today(), -2), cents: 4000 });

    // Another client's fee, or a different amount, is refused.
    expect((await t.payFee(fee!, { clientId: t.otherClient })).statusCode).toBe(400);
    expect((await t.payFee(fee!, { cents: 3000 })).statusCode).toBe(400);
    // Paid (with a $5 discount), not taxed even if marked taxable.
    const sale = await t.payFee(fee!, { discountCents: 500, taxable: true });
    expect(sale.statusCode).toBe(201);
    const receipt = (await t.req("GET", `/sales/${sale.json().id}`)).json();
    expect(receipt).toMatchObject({ taxCents: 0, totalCents: 3500 });
    expect(await t.fees()).toEqual([]);
    expect((await t.payFee(fee!)).json().error).toBe("fee_not_owed");
    const client = (await t.req("GET", `/clients/${t.clientId}`)).json();
    expect(client.fees).toEqual([expect.objectContaining({ id: fee!.id, status: "paid", cents: 4000 })]);

    // The mark cannot be taken off once the fee is paid.
    expect((await t.req("POST", `/appointments/${appt}/no-show`, { date: plusDays(today(), -2), noShow: false })).json().error).toBe("fee_paid");

    // Profit and loss: the fee (less its discount) is income on its own line.
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    const rows = pl.tables.flatMap((tb: { rows: Array<{ cells: unknown[] }> }) => tb.rows.map((r) => r.cells));
    expect(rows).toContainEqual(["No-show and late-cancel fees", 4000]);
    expect(rows).toContainEqual(["Discounts", -500]);
  });

  it("no fee when the business has none, or when staff choose not to charge it; an owed fee goes away with the mark", async () => {
    const t = await setup();
    const a1 = await t.bookPast(1);
    expect((await t.req("POST", `/appointments/${a1}/no-show`, { date: plusDays(today(), -1), noShow: true })).json().feeCents).toBe(0);
    await t.settings({ noShowFeeCents: 4000 });
    const a2 = await t.bookPast(3);
    expect((await t.req("POST", `/appointments/${a2}/no-show`, { date: plusDays(today(), -3), noShow: true, chargeFee: false })).json().feeCents).toBe(0);
    expect(await t.fees()).toEqual([]);
    const a3 = await t.bookPast(4);
    await t.req("POST", `/appointments/${a3}/no-show`, { date: plusDays(today(), -4), noShow: true });
    expect(await t.fees()).toHaveLength(1);
    expect((await t.req("POST", `/appointments/${a3}/no-show`, { date: plusDays(today(), -4), noShow: false })).statusCode).toBe(200);
    expect(await t.fees()).toEqual([]);
  });

  it("a late cancellation can carry its fee", async () => {
    const t = await setup();
    await t.settings({ lateCancelFeeCents: 2500 });
    const tomorrow = plusDays(today(), 1);
    const appt = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, date: tomorrow, startMinute: 600, durationMinutes: 60, recurrence: null })).json().id;
    await t.req("POST", `/appointments/${appt}/cancel`, { date: tomorrow, late: true });
    expect(await t.fees()).toEqual([expect.objectContaining({ kind: "late_cancel", cents: 2500 })]);
    const appt2 = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.otherClient, date: tomorrow, startMinute: 700, durationMinutes: 60, recurrence: null })).json().id;
    await t.req("POST", `/appointments/${appt2}/cancel`, { date: tomorrow, late: true, chargeFee: false });
    expect(await t.fees(t.otherClient)).toEqual([]);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE resource_id = $1 AND action = 'appointment.cancel_visit'", [appt])).rows[0].metadata;
    expect(audit).toEqual({ date: tomorrow, late: true, feeCents: 2500, depositKeptCents: 0, depositRefundedCents: 0 });
  });

  it("a late cancellation can cost the full price of the visit: the client's own price, else the service's", async () => {
    const t = await setup();
    await t.settings({ lateCancelFeeCents: 2500, lateCancelFullPrice: true });
    expect((await t.req("GET", "/pos/settings")).json().lateCancelFullPrice).toBe(true);
    const svc = (await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 10000 })).json().id as string;
    await t.req("PUT", `/clients/${t.otherClient}/prices`, { prices: [{ kind: "service", itemId: svc, priceCents: 8500 }] });
    const tomorrow = plusDays(today(), 1);
    const book = async (clientId: string, startMinute: number) =>
      (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, serviceId: svc, date: tomorrow, startMinute, durationMinutes: 60, recurrence: null })).json().id as string;
    const res = await t.req("POST", `/appointments/${await book(t.clientId, 600)}/cancel`, { date: tomorrow, late: true });
    expect(res.json().feeCents).toBe(10000);
    expect(await t.fees()).toEqual([expect.objectContaining({ kind: "late_cancel", cents: 10000 })]);
    await t.req("POST", `/appointments/${await book(t.otherClient, 700)}/cancel`, { date: tomorrow, late: true });
    expect(await t.fees(t.otherClient)).toEqual([expect.objectContaining({ kind: "late_cancel", cents: 8500 })]);
    // The time was filled: staff don't charge it, and it is still recorded as late.
    const third = (await t.req("POST", "/clients", { name: "Sam Lee" })).json().id as string;
    expect((await t.req("POST", `/appointments/${await book(third, 800)}/cancel`, { date: tomorrow, late: true, chargeFee: false })).json().feeCents).toBe(0);
    expect(await t.fees(third)).toEqual([]);
  });

  it("a no-show can cost the full price of the visit", async () => {
    const t = await setup();
    await t.settings({ noShowFeeCents: 4000, noShowFullPrice: true });
    const svc = (await t.req("POST", "/services", { name: "90-minute massage", durationMinutes: 90, priceCents: 14000 })).json().id as string;
    const yesterday = plusDays(today(), -1);
    const appt = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, serviceId: svc, date: yesterday, startMinute: 600, durationMinutes: 90, recurrence: null, allowOutsideHours: true })).json().id;
    const res = await t.req("POST", `/appointments/${appt}/no-show`, { date: yesterday, noShow: true });
    expect(res.json().feeCents).toBe(14000);
    expect(await t.fees()).toEqual([expect.objectContaining({ kind: "no_show", cents: 14000 })]);
  });

  it("a client who owes a charge can't be booked again until it is paid or waived", async () => {
    const t = await setup();
    await t.settings({ noShowFeeCents: 4000 });
    await t.req("POST", `/appointments/${await t.bookPast(1)}/no-show`, { date: plusDays(today(), -1), noShow: true });
    const next = { staffUserId: t.ownerId, clientId: t.clientId, date: plusDays(today(), 3), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true };
    const refused = await t.req("POST", "/appointments", next);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "fee_owed" });
    // Other clients book as usual.
    expect((await t.req("POST", "/appointments", { ...next, clientId: t.otherClient })).statusCode).toBe(201);
    // Staff can book anyway (a medical or other forgivable reason): the charge stays owed, and who did it is kept.
    const anyway = await t.req("POST", "/appointments", { ...next, startMinute: 800, allowUnpaidFee: true });
    expect(anyway.statusCode).toBe(201);
    expect(await t.fees()).toHaveLength(1);
    const override = await db.query("SELECT actor_user_id, metadata FROM audit_events WHERE action = 'appointment.fee_override' AND resource_id = $1", [anyway.json().id]);
    expect(override.rows[0]).toMatchObject({ actor_user_id: t.ownerId, metadata: { clientId: t.clientId } });
    const [fee] = await t.fees();
    await t.req("POST", `/fees/${fee!.id}/waive`, {});
    expect((await t.req("POST", "/appointments", { ...next, startMinute: 700 })).statusCode).toBe(201);
  });

  it("a fee can be waived (recorded); then it cannot be paid; bookkeepers cannot waive", async () => {
    const t = await setup();
    await t.settings({ noShowFeeCents: 4000 });
    const appt = await t.bookPast(1);
    await t.req("POST", `/appointments/${appt}/no-show`, { date: plusDays(today(), -1), noShow: true });
    const [fee] = await t.fees();
    const keeper = await t.member("bookkeeper");
    expect((await t.req("POST", `/fees/${fee!.id}/waive`, {}, keeper)).statusCode).toBe(403);
    const staff = await t.member("staff");
    // Another provider's client's fee: not theirs to see or waive, until the client agrees to share.
    expect((await t.req("POST", `/fees/${fee!.id}/waive`, {}, staff)).statusCode).toBe(404);
    await shareClient(app, t.cookie, t.businessId, t.clientId, [(await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff } })).json().user.id]);
    expect((await t.req("POST", `/fees/${fee!.id}/waive`, {}, staff)).statusCode).toBe(200);
    expect((await t.req("POST", `/fees/${fee!.id}/waive`, {})).json().error).toBe("fee_not_owed");
    expect((await t.payFee(fee!)).json().error).toBe("fee_not_owed");
    expect((await t.req("GET", `/clients/${t.clientId}`)).json().fees).toEqual([expect.objectContaining({ status: "waived" })]);
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'fee.waive' AND resource_id = $1", [fee!.id])).rowCount).toBe(1);
  });

  it("two checkouts at once cannot both pay the same fee", async () => {
    const t = await setup();
    await t.settings({ noShowFeeCents: 4000 });
    const appt = await t.bookPast(1);
    await t.req("POST", `/appointments/${appt}/no-show`, { date: plusDays(today(), -1), noShow: true });
    const [fee] = await t.fees();
    const results = await Promise.all([t.payFee(fee!), t.payFee(fee!), t.payFee(fee!)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });
});
