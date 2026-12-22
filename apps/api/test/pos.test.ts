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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const clientId = (await app.inject({ method: "POST", url: `${base}/clients`, headers: { ...H, cookie }, payload: { name: "Jamie Rivera" } })).json().id;
  const post = (url: string, payload: unknown) => app.inject({ method: "POST", url: `${base}${url}`, headers: { ...H, cookie }, payload: payload as object });
  const put = (url: string, payload: unknown) => app.inject({ method: "PUT", url: `${base}${url}`, headers: { ...H, cookie }, payload: payload as object });
  const get = (url: string) => app.inject({ method: "GET", url: `${base}${url}`, headers: { cookie } });
  return { cookie, businessId, base, ownerId, clientId, post, put, get };
}

const massage = { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false };
const oil = { kind: "product", name: "Massage oil", unitCents: 1599, quantity: 2, taxable: true };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

describe("settings and products", () => {
  it("saves the tax rate and Venmo / Cash App names, cleaning @ and $", async () => {
    const t = await setup();
    const res = await t.put("/pos/settings", { taxRateBps: 825, venmoUsername: "@Healing-Hands", cashtag: "$HealingHands" });
    expect(res.json()).toEqual({ taxRateBps: 825, venmoUsername: "Healing-Hands", cashtag: "HealingHands" });
    expect((await t.get("/pos/settings")).json()).toEqual({
      taxRateBps: 825, venmoUsername: "Healing-Hands", cashtag: "HealingHands", noShowFeeCents: 0, lateCancelFeeCents: 0, lateCancelHours: 24, lateCancelFullPrice: false, noShowFullPrice: false, cancelPolicyNote: "", stripeConnected: false, achPayments: false, cashAppPayments: false,
    });
    expect((await t.put("/pos/settings", { taxRateBps: 0, venmoUsername: "x", cashtag: "" })).statusCode).toBe(400);
  });

  it("adds products and sets service prices", async () => {
    const t = await setup();
    expect((await t.post("/products", { name: "Massage oil", priceCents: 1599 })).statusCode).toBe(201);
    expect((await t.get("/products")).json().products).toEqual([expect.objectContaining({ name: "Massage oil", priceCents: 1599, taxable: true })]);
    const svc = (await t.post("/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 0 })).json().id;
    expect((await t.put(`/services/${svc}`, { name: "60-minute massage", durationMinutes: 60, priceCents: 9000, taxable: false })).statusCode).toBe(200);
    expect((await t.get("/services")).json().services[0]).toMatchObject({ priceCents: 9000, taxable: false });
  });
});

describe("removing a service", () => {
  it("takes it off the list and online booking; booked visits and sales keep its name", async () => {
    const t = await setup();
    const svc = (await t.post("/services", { name: "Signature ritual", durationMinutes: 75, priceCents: 12000 })).json().id as string;
    const visitDay = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const appt = await t.post("/appointments", { staffUserId: t.ownerId, clientId: t.clientId, serviceId: svc, date: visitDay, startMinute: 600, durationMinutes: 75, recurrence: null, allowOutsideHours: true });
    expect(appt.statusCode).toBe(201);
    expect((await t.post("/sales", { clientId: t.clientId, lines: [{ kind: "service", name: "Signature ritual", unitCents: 12000, quantity: 1, taxable: false, serviceId: svc }], payments: [{ method: "cash", amountCents: 12000 }] })).statusCode).toBe(201);

    const del = (id: string, cookie = t.cookie) => app.inject({ method: "DELETE", url: `${t.base}/services/${id}`, headers: { ...H, cookie } });
    // Only the owner removes services.
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    expect((await del(svc, staff.cookie)).statusCode).toBe(403);

    expect((await del(svc)).json()).toEqual({ removed: true });
    expect((await t.get("/services")).json().services.map((s: { name: string }) => s.name)).not.toContain("Signature ritual");
    // Removed already, or someone else's: not found.
    expect((await del(svc)).statusCode).toBe(404);
    const other = await setup();
    const theirs = (await other.post("/services", { name: "Theirs", durationMinutes: 30 })).json().id as string;
    expect((await del(theirs)).statusCode).toBe(404);
    // The booked visit and the sale keep the name.
    const visits = (await t.get(`/appointments?from=${visitDay}&to=${visitDay}`)).json().visits;
    expect(visits[0].serviceName).toBe("Signature ritual");
    const audit = (await db.query("SELECT outcome FROM audit_events WHERE action = 'service.remove' AND resource_id = $1", [svc])).rows;
    expect(audit).toEqual([{ outcome: "success" }]);
    // The same name can be added again.
    expect((await t.post("/services", { name: "Signature ritual", durationMinutes: 60 })).statusCode).toBe(201);
  });
});

describe("checking out", () => {
  it("records a sale with tax, a tip, split payment and change; numbers receipts", async () => {
    const t = await setup();
    await t.put("/pos/settings", { taxRateBps: 825, venmoUsername: "", cashtag: "" });
    // 90.00 + 31.98 + tax 2.64 + tip 18.00 = 142.62
    const res = await t.post("/sales", {
      clientId: t.clientId,
      lines: [massage, oil],
      tipCents: 1800,
      payments: [
        { method: "cash", amountCents: 4262, tenderedCents: 5000 },
        { method: "venmo", amountCents: 10000 },
      ],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ receiptNumber: 1, totalCents: 14262, taxCents: 264, changeCents: 738 });
    const receipt = (await t.get(`/sales/${res.json().id}`)).json();
    expect(receipt).toMatchObject({ clientName: "Jamie Rivera", totalCents: 14262, saleDate: today() });
    expect(receipt.lines).toHaveLength(2);
    expect(receipt.payments.map((p: { method: string }) => p.method)).toEqual(["cash", "venmo"]);
    const second = await t.post("/sales", { lines: [oil], payments: [{ method: "check", amountCents: 3462, reference: "1042" }] });
    expect(second.json().receiptNumber).toBe(2);
  });

  it("refuses payments that do not add up to the total", async () => {
    const t = await setup();
    const res = await t.post("/sales", { lines: [massage], payments: [{ method: "cash", amountCents: 8000 }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("$10.00 is still to be paid.");
  });

  it("checks out a visit once, and links it on the schedule", async () => {
    const t = await setup();
    const appt = (
      await t.post("/appointments", { staffUserId: t.ownerId, clientId: t.clientId, date: TUE, startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } } })
    ).json().id;
    const first = await t.post("/sales", { appointmentId: appt, visitDate: TUE, lines: [massage], payments: [{ method: "cashapp", amountCents: 9000 }] });
    expect(first.statusCode).toBe(201);
    const again = await t.post("/sales", { appointmentId: appt, visitDate: TUE, lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toMatch(/already checked out \(receipt #1\)/);
    expect((await t.post("/sales", { appointmentId: appt, visitDate: TUE, lines: [oil], payments: [{ method: "cash", amountCents: 3198 }], allowAnother: true })).statusCode).toBe(201);
    const wrongDay = await t.post("/sales", { appointmentId: appt, visitDate: "2026-12-02", lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] });
    expect(wrongDay.statusCode).toBe(400);
    const visits = (await t.get(`/appointments?from=${TUE}&to=2026-12-08`)).json().visits;
    expect(visits[0].saleId).toBe(first.json().id);
    expect(visits[1].saleId).toBeNull();
    const receipt = (await t.get(`/sales/${first.json().id}`)).json();
    expect(receipt).toMatchObject({ clientName: "Jamie Rivera", visitDate: TUE });
  });
});

describe("refunds and the end-of-day summary", () => {
  it("refunds up to what was paid and nets it out by method", async () => {
    const t = await setup();
    const a = (await t.post("/sales", { clientId: t.clientId, lines: [massage], tipCents: 1000, payments: [{ method: "cash", amountCents: 10000 }] })).json();
    await t.post("/sales", { lines: [oil], payments: [{ method: "venmo", amountCents: 3198 }] });
    await t.post("/sales", { lines: [massage], payments: [{ method: "check", amountCents: 4000, reference: "77" }, { method: "cashapp", amountCents: 5000 }] });
    expect((await t.post(`/sales/${a.id}/refund`, { method: "cash", amountCents: 2500, reason: "Short session" })).statusCode).toBe(201);
    const tooMuch = await t.post(`/sales/${a.id}/refund`, { method: "cash", amountCents: 8000 });
    expect(tooMuch.statusCode).toBe(400);
    const day = today();
    const list = (await t.get(`/sales?from=${day}&to=${day}`)).json();
    expect(list.summary).toEqual({
      count: 3,
      totalCents: 10000 + 3198 + 9000,
      taxCents: 0,
      tipCents: 1000,
      refundedCents: 2500,
      netCents: 10000 + 3198 + 9000 - 2500,
      byMethod: { cash: 7500, check: 4000, venmo: 3198, cashapp: 5000, card_external: 0, other: 0, package: 0, gift: 0, credit: 0, card_online: 0, later: 0 },
      packagesSoldCents: 0,
      packageSessionsUsedCents: 0,
      prepaidOwedCents: 0,
      giftSoldCents: 0,
      giftUsedCents: 0,
      giftOutstandingCents: 0,
    });
    expect(list.sales.find((s: { id: string }) => s.id === a.id)).toMatchObject({ refundedCents: 2500, clientName: "Jamie Rivera" });
    const receipt = (await t.get(`/sales/${a.id}`)).json();
    expect(receipt.refunds).toEqual([{ id: expect.any(String), canUndo: true, method: "cash", amountCents: 2500, reason: "Short session", date: day }]);
  });
});

describe("permissions and privacy", () => {
  it("bookkeepers see reports but cannot sell; others' sales are hidden", async () => {
    const t = await setup();
    const sale = (await t.post("/sales", { clientId: t.clientId, lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] })).json();
    const keeper = await signUp(app);
    const keeperId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: keeper.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [t.businessId, keeperId]);
    const day = today();
    const report = await app.inject({ method: "GET", url: `${t.base}/sales?from=${day}&to=${day}`, headers: { cookie: keeper.cookie } });
    expect(report.statusCode).toBe(200);
    expect(report.json().sales[0].clientName).toBeNull(); // no access to client names
    const sell = await app.inject({ method: "POST", url: `${t.base}/sales`, headers: { ...H, cookie: keeper.cookie }, payload: { lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] } });
    expect(sell.statusCode).toBe(403);
    const other = await setup();
    expect((await other.get(`/sales/${sale.id}`)).statusCode).toBe(404);
  });

  it("stores payment references encrypted and keeps names out of the audit log", async () => {
    const t = await setup();
    await t.post("/sales", { clientId: t.clientId, lines: [massage], payments: [{ method: "venmo", amountCents: 9000, reference: "from Jamie R" }] });
    const raw = JSON.stringify((await db.query("SELECT * FROM sale_payments")).rows);
    expect(raw).not.toContain("Jamie");
    const audit = JSON.stringify((await db.query("SELECT * FROM audit_events WHERE business_id = $1", [t.businessId])).rows);
    expect(audit).not.toContain("Jamie");
  });
});
