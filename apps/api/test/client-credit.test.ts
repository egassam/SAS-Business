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
const massage = { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false };

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, uid, role]);
    return u.cookie;
  };
  const client = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id as string;
  const credit = async (id = client) => (await req("GET", `/clients/${id}/credit`)).json();
  const report = async (id: string) => (await req("GET", `/reports/${id}?from=${today()}&to=${today()}`)).json();
  return { businessId, req, member, client, credit, report };
}

describe("account credit", () => {
  it("takes money ahead, spends it at checkout, puts a refund back on account, and corrects it", async () => {
    const t = await setup();
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "received", amountCents: 10000, method: "zelle", note: "Paid ahead" })).statusCode).toBe(201);
    expect((await t.credit()).balanceCents).toBe(10000);
    // A $90 massage paid entirely with credit.
    const sale = await t.req("POST", "/sales", { clientId: t.client, lines: [massage], payments: [{ method: "credit", amountCents: 9000 }] });
    expect(sale.statusCode).toBe(201);
    expect((await t.credit()).balanceCents).toBe(1000);
    // Not enough left for another.
    const tooMuch = await t.req("POST", "/sales", { clientId: t.client, lines: [massage], payments: [{ method: "credit", amountCents: 9000 }] });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().message).toBe("Only $10.00 of account credit is available.");
    // Credit plus cash.
    expect((await t.req("POST", "/sales", { clientId: t.client, lines: [massage], payments: [{ method: "credit", amountCents: 1000 }, { method: "cash", amountCents: 8000 }] })).statusCode).toBe(201);
    expect((await t.credit()).balanceCents).toBe(0);
    // Credit needs a client.
    expect((await t.req("POST", "/sales", { lines: [massage], payments: [{ method: "credit", amountCents: 9000 }] })).statusCode).toBe(400);
    // A refund put back on account.
    expect((await t.req("POST", `/sales/${sale.json().id}/refund`, { method: "credit", amountCents: 4500 })).statusCode).toBe(201);
    expect((await t.credit()).balanceCents).toBe(4500);
    // A correction needs a reason; paying back can't go below zero.
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "adjusted", amountCents: -500, note: "" })).statusCode).toBe(400);
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "adjusted", amountCents: -500, note: "Typo in the refund" })).statusCode).toBe(201);
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "paid_back", amountCents: 5000, method: "cash" })).json().message).toBe("That's more than the $40.00 on account.");
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "paid_back", amountCents: 4000, method: "cash" })).statusCode).toBe(201);
    const c = await t.credit();
    expect(c.balanceCents).toBe(0);
    expect(c.entries.map((e: { kind: string; amountCents: number }) => [e.kind, e.amountCents])).toEqual([
      ["paid_back", -4000], ["adjusted", -500], ["returned", 4500], ["used", -1000], ["used", -9000], ["received", 10000],
    ]);
    expect(c.entries.find((e: { kind: string }) => e.kind === "adjusted").note).toBe("Typo in the refund");
    // Entries are never changed or deleted.
    await expect(db.query("DELETE FROM client_credit_entries WHERE client_id = $1", [t.client])).rejects.toThrow(/never changed/);

    // Reports: money in counts the Zelle payment ahead and the cash; credit spent isn't new money.
    const money = await t.report("money-in-out");
    const rows = Object.fromEntries(money.tables[0].rows.map((r: { cells: unknown[] }) => [r.cells[0], r.cells.slice(1)]));
    expect(rows.Zelle).toEqual([10000, 0, 0, 10000]);
    expect(rows.Cash).toEqual([8000, 4000, 0, 4000]);
    const owed = await t.report("owed");
    expect(owed.summary.find((s: { label: string }) => s.label === "Account credit").cents).toBe(0);
  });

  it("pays an invoice with credit, and puts it back if the payment is removed", async () => {
    const t = await setup();
    await t.req("POST", `/clients/${t.client}/credit`, { kind: "received", amountCents: 20000, method: "check" });
    const inv = (await t.req("POST", "/invoices", { clientId: t.client, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 400, unitCents: 7500 }] })).json().id;
    await t.req("POST", `/invoices/${inv}/send`, { how: "mark" });
    expect((await t.req("POST", `/invoices/${inv}/payments`, { paidDate: today(), amountCents: 30000, method: "credit" })).json().message).toBe("Only $200.00 of account credit is available.");
    const pay = await t.req("POST", `/invoices/${inv}/payments`, { paidDate: today(), amountCents: 20000, method: "credit" });
    expect(pay.statusCode).toBe(201);
    expect((await t.credit()).balanceCents).toBe(0);
    expect((await t.req("GET", `/invoices/${inv}`)).json().balanceCents).toBe(10000);
    expect((await t.credit()).entries[0]).toMatchObject({ kind: "used", invoiceNumber: 1 });
    await t.req("DELETE", `/invoices/${inv}/payments/${pay.json().id}`);
    expect((await t.credit()).balanceCents).toBe(20000);
    // Credit used on an invoice is not new money in.
    const money = await t.report("money-in-out");
    expect(money.summary[0].cents).toBe(20000);
  });

  it("imports balances brought over from QuickBooks, once per client", async () => {
    const t = await setup();
    const sam = (await t.req("POST", "/clients", { name: "Sam Lee" })).json().id;
    const r = await t.req("POST", "/credits/import", { asOf: today(), entries: [{ clientId: t.client, amountCents: 12500 }, { clientId: sam, amountCents: 4000 }] });
    expect(r.json()).toEqual({ imported: 2, skipped: [], totalCents: 16500 });
    expect((await t.credit()).entries[0]).toMatchObject({ kind: "opening", amountCents: 12500, note: "Brought over from QuickBooks" });
    // The same file again changes nothing.
    expect((await t.req("POST", "/credits/import", { asOf: today(), entries: [{ clientId: t.client, amountCents: 12500 }] })).json()).toEqual({ imported: 0, skipped: [t.client], totalCents: 0 });
    expect((await t.credit()).balanceCents).toBe(12500);
    // Balances brought over are owed to clients, not income or money in.
    const owed = await t.report("owed");
    expect(owed.summary.find((s: { label: string }) => s.label === "Account credit").cents).toBe(16500);
    expect((await t.report("profit-loss")).summary[0].cents).toBe(0);
    expect((await t.report("money-in-out")).summary[0].cents).toBe(0);
    // Another business's client can't be imported into.
    const other = await setup();
    expect((await t.req("POST", "/credits/import", { asOf: today(), entries: [{ clientId: other.client, amountCents: 100 }] })).statusCode).toBe(400);
  });

  it("lets the front desk take money ahead but not correct or import; the bookkeeper corrects", async () => {
    const t = await setup();
    const desk = await t.member("front_desk");
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "received", amountCents: 5000, method: "cash" }, desk)).statusCode).toBe(201);
    expect((await t.req("POST", `/clients/${t.client}/credit`, { kind: "adjusted", amountCents: 100, note: "x" }, desk)).statusCode).toBe(403);
    expect((await t.req("POST", "/credits/import", { asOf: today(), entries: [{ clientId: t.client, amountCents: 100 }] }, desk)).statusCode).toBe(403);
    const deskView = (await t.req("GET", `/clients/${t.client}/credit`, undefined, desk)).json();
    expect(deskView).toMatchObject({ balanceCents: 5000, canTakeMoney: true, canCorrect: false });
    const staff = await t.member("staff");
    expect((await t.req("GET", `/clients/${t.client}/credit`, undefined, staff)).statusCode).toBe(404); // not their client
  });
});
