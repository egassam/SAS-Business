import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { runMonthlyBilling } from "../src/routes/monthly-billing.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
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
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id as string;
  const service = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 7000 })).json().id as string;
  // Jamie's own price.
  await req("PUT", `/clients/${clientId}/prices`, { prices: [{ kind: "service", itemId: service, priceCents: 6500 }] });
  const book = async (date: string, minute = 600) =>
    (await req("POST", "/appointments", { staffUserId: ownerId, clientId, serviceId: service, date, startMinute: minute, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id as string;
  const visit = async (appt: string, date: string) =>
    ((await req("GET", `/appointments?from=${date}&to=${date}`)).json().visits as Array<{ appointmentId: string; billing: { status: string; invoiceId: string | null } | null; noShowFee: { feeStatus: string } | null }>).find((v) => v.appointmentId === appt)!;
  return { businessId, ownerId, req, member, clientId, service, book, visit };
}

describe("monthly billing", () => {
  it("bills a client's visits on one invoice instead of at checkout, with fees, and shows each visit as waiting, invoiced and paid", async () => {
    const t = await setup();
    const d = (n: number) => plusDays(today(), n);
    // Off by default: visits need checking out as usual.
    expect((await t.req("GET", `/clients/${t.clientId}/monthly-billing`)).json()).toMatchObject({ on: false, waitingVisits: 0 });
    const a1 = await t.book(d(-30));
    const a2 = await t.book(d(-20));
    const a3 = await t.book(d(-3));
    const checkedOut = await t.book(d(-10));
    const missed = await t.book(d(-15));
    const future = await t.book(d(5));
    expect((await t.visit(a1, d(-30))).billing).toBeNull();

    // Checked out the usual way before monthly billing: it stays off the invoice.
    expect((await t.req("POST", "/sales", { clientId: t.clientId, appointmentId: checkedOut, visitDate: d(-10), lines: [{ kind: "service", name: "60-minute massage", unitCents: 6500, quantity: 1, taxable: false, serviceId: t.service }], payments: [{ method: "cash", amountCents: 6500 }] })).statusCode).toBe(201);
    // A no-show with a $40 fee goes on the invoice as its own line.
    await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", noShowFeeCents: 4000 });
    expect((await t.req("POST", `/appointments/${missed}/no-show`, { date: d(-15), noShow: true })).statusCode).toBe(200);

    // Front desk can't turn it on (no invoices); the owner can.
    const desk = await t.member("front_desk");
    expect((await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: true }, desk)).statusCode).toBe(403);
    const on = await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: true, since: d(-40) });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ on: true, since: d(-40), waitingVisits: 3, waitingFees: 1, waitingCents: 3 * 6500 + 4000 });
    expect((await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: true, since: d(1) })).statusCode).toBe(400);

    // The schedule shows them as billed monthly, not unpaid; the checked-out one stays paid.
    expect((await t.visit(a1, d(-30))).billing).toEqual({ status: "monthly", invoiceId: null });
    expect((await t.visit(future, d(5))).billing).toEqual({ status: "monthly", invoiceId: null });
    expect((await t.visit(checkedOut, d(-10))).billing).toBeNull();
    expect((await t.visit(missed, d(-15))).billing).toBeNull();

    // Make the invoice now: everything up to today, one line a visit at Jamie's price, then the fee.
    const made = await t.req("POST", `/clients/${t.clientId}/monthly-billing/invoice`);
    expect(made.statusCode).toBe(201);
    const id = made.json().id as string;
    const inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ state: "draft", clientId: t.clientId, totalCents: 3 * 6500 + 4000, billingMonth: null });
    expect(inv.lines.map((l: { description: string; serviceDate: string; unitCents: number }) => [l.description, l.serviceDate, l.unitCents])).toEqual([
      ["60-minute massage", d(-30), 6500],
      ["No-show fee", d(-15), 4000],
      ["60-minute massage", d(-20), 6500],
      ["60-minute massage", d(-3), 6500],
    ].sort((x, y) => (x[1] as string).localeCompare(y[1] as string)));
    expect(inv.lines.find((l: { appointmentId: string | null }) => l.appointmentId === a2)).toMatchObject({ visitDate: d(-20) });
    // The fee is now collected on the invoice, not at checkout, and doesn't block booking.
    expect((await t.visit(missed, d(-15))).noShowFee).toMatchObject({ feeStatus: "invoiced" });
    expect((await t.visit(a1, d(-30))).billing).toEqual({ status: "invoiced", invoiceId: id });
    expect((await t.visit(future, d(5))).billing).toEqual({ status: "monthly", invoiceId: null });
    expect((await t.req("POST", `/appointments/${missed}/no-show`, { date: d(-15), noShow: false })).statusCode).toBe(409);
    expect((await t.req("GET", `/clients/${t.clientId}/monthly-billing`)).json()).toMatchObject({ waitingVisits: 0, waitingFees: 0, drafts: [{ id, totalCents: 23500 }] });
    expect((await t.req("POST", `/clients/${t.clientId}/monthly-billing/invoice`)).json().error).toBe("nothing_to_bill");

    // A visit can't be billed twice, nor go on another client's invoice.
    const visitLine = inv.lines.find((l: { appointmentId: string | null }) => l.appointmentId === a1);
    const again = await t.req("POST", "/invoices", { clientId: t.clientId, invoiceDate: today(), termsDays: 15, lines: [visitLine] });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("visit_invoiced");
    const other = (await t.req("POST", "/clients", { name: "Alex Kim" })).json().id;
    expect((await t.req("POST", "/invoices", { clientId: other, invoiceDate: today(), termsDays: 15, lines: [visitLine] })).statusCode).toBe(400);

    // Editing the draft keeps the links (the editor sends them back).
    const edited = await t.req("PUT", `/invoices/${id}`, { clientId: t.clientId, invoiceDate: today(), termsDays: 15, lines: inv.lines.filter((l: { appointmentId: string | null }) => l.appointmentId !== a3) });
    expect(edited.statusCode).toBe(200);
    expect((await t.visit(a1, d(-30))).billing).toEqual({ status: "invoiced", invoiceId: id });
    // The line taken off waits for the next invoice again.
    expect((await t.visit(a3, d(-3))).billing).toEqual({ status: "monthly", invoiceId: null });

    // Sent and paid in full: the visits show paid.
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "mark" })).statusCode).toBe(200);
    expect((await t.req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 2 * 6500 + 4000, method: "check" })).statusCode).toBe(201);
    expect((await t.visit(a1, d(-30))).billing).toEqual({ status: "paid", invoiceId: id });

    // Turned off: unbilled visits need checking out again; billed ones stay as they are.
    expect((await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: false })).json()).toMatchObject({ on: false });
    expect((await t.visit(a3, d(-3))).billing).toBeNull();
    expect((await t.visit(a1, d(-30))).billing).toEqual({ status: "paid", invoiceId: id });

    // Audit: ids only.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'client.monthly_billing%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((r) => r.action)).toContain("client.monthly_billing_update");
    expect(JSON.stringify(audit)).not.toContain("Jamie");
  });

  it("deleting or voiding the invoice puts the visits and fees back to wait for the next one", async () => {
    const t = await setup();
    const d = (n: number) => plusDays(today(), n);
    const a = await t.book(d(-5));
    const missed = await t.book(d(-4));
    await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", noShowFeeCents: 2500 });
    await t.req("POST", `/appointments/${missed}/no-show`, { date: d(-4), noShow: true });
    await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: true, since: d(-10) });
    const first = (await t.req("POST", `/clients/${t.clientId}/monthly-billing/invoice`)).json().id;
    expect((await t.visit(missed, d(-4))).noShowFee).toMatchObject({ feeStatus: "invoiced" });
    expect((await t.req("DELETE", `/invoices/${first}`)).statusCode).toBe(200);
    expect((await t.visit(a, d(-5))).billing).toEqual({ status: "monthly", invoiceId: null });
    expect((await t.visit(missed, d(-4))).noShowFee).toMatchObject({ feeStatus: "owed" });

    const second = (await t.req("POST", `/clients/${t.clientId}/monthly-billing/invoice`)).json().id;
    await t.req("POST", `/invoices/${second}/send`, { how: "mark" });
    expect((await t.req("POST", `/invoices/${second}/void`)).statusCode).toBe(200);
    expect((await t.visit(a, d(-5))).billing).toEqual({ status: "monthly", invoiceId: null });
    expect((await t.visit(missed, d(-4))).noShowFee).toMatchObject({ feeStatus: "owed" });
  });

  it("on the 1st, makes one draft per client for last month's visits, once", async () => {
    const t = await setup();
    const first = `${today().slice(0, 7)}-01`;
    const lastMonthEnd = plusDays(first, -1);
    const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;
    const month = lastMonthEnd.slice(0, 7);
    const a = await t.book(lastMonthStart);
    const b = await t.book(lastMonthEnd, 700);
    await t.book(today(), 800); // this month: waits for next month's draft
    await t.req("PUT", `/clients/${t.clientId}/monthly-billing`, { on: true, since: lastMonthStart });
    // Turned on from last month, so last month is billed on the next run.
    expect((await db.query("SELECT bill_monthly_done FROM clients WHERE id = $1", [t.clientId])).rows[0].bill_monthly_done < month).toBe(true);

    expect((await runMonthlyBilling(db, crypto)).made).toBeGreaterThanOrEqual(1);
    const drafts = (await db.query("SELECT id, billing_month, created_by FROM invoices WHERE client_id = $1", [t.clientId])).rows;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ billing_month: month, created_by: null });
    const inv = (await t.req("GET", `/invoices/${drafts[0].id}`)).json();
    expect(inv.lines.map((l: { appointmentId: string }) => l.appointmentId)).toEqual([a, b]);
    expect(inv.note).toMatch(/^Services for /);

    // Run again: nothing new.
    await runMonthlyBilling(db, crypto);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM invoices WHERE client_id = $1", [t.clientId])).rows[0].n).toBe(1);
  });
});
