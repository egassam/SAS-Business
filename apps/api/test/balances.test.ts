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
const tomorrow = () => new Date(Date.parse(`${today()}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "services", timezone: "America/Chicago" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, uid, role]);
    return u.cookie;
  };
  const client = async (name: string) => (await req("POST", "/clients", { name })).json().id as string;
  const balances = async (c = cookie) => (await req("GET", "/client-balances", undefined, c)).json().balances as Array<Record<string, unknown>>;
  const one = async (id: string) => (await req("GET", `/client-balances?clientId=${id}`)).json().balances[0];
  const report = async (id: string) => (await req("GET", `/reports/${id}?from=${today()}&to=${today()}`)).json();
  return { businessId, req, member, client, balances, one, report };
}

describe("client balances", () => {
  it("shows credit and what is owed (unpaid invoices), and only clients with a balance in the list", async () => {
    const t = await setup();
    const org = await t.client("Riverside Co.");
    const ahead = await t.client("Sam Lee");
    await t.client("No Balance");
    // An invoice for $320, $120 paid.
    const inv = (await t.req("POST", "/invoices", { clientId: org, invoiceDate: today(), termsDays: 15, lines: [{ description: "Weekly visits", quantityHundredths: 400, unitCents: 8000, taxable: false }] })).json().id;
    expect((await t.req("POST", `/invoices/${inv}/send`, { how: "mark" })).statusCode).toBe(200);
    expect((await t.req("POST", `/invoices/${inv}/payments`, { paidDate: today(), amountCents: 12000, method: "check" })).statusCode).toBe(201);
    // A draft doesn't count until it's sent.
    await t.req("POST", "/invoices", { clientId: org, invoiceDate: today(), termsDays: 15, lines: [{ description: "Draft", quantityHundredths: 100, unitCents: 5000, taxable: false }] });
    await t.req("POST", `/clients/${ahead}/credit`, { kind: "received", amountCents: 5000, method: "cash" });

    const list = await t.balances();
    expect(list).toHaveLength(2);
    expect(list.find((b) => b.clientId === org)).toMatchObject({ owedCents: 20000, invoicesOwedCents: 20000, openInvoices: 1, feesOwedCents: 0, creditCents: 0 });
    expect(list.find((b) => b.clientId === ahead)).toMatchObject({ owedCents: 0, creditCents: 5000 });
    expect(await t.one(ahead)).toMatchObject({ creditCents: 5000, owedCents: 0 });
    const audit = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'client.balances_view'", [t.businessId]);
    expect(audit.rowCount).toBeGreaterThan(0);
  });

  it("is only for people who check out or see the books, and only their clients", async () => {
    const t = await setup();
    const c = await t.client("Jamie Rivera");
    await t.req("POST", `/clients/${c}/credit`, { kind: "received", amountCents: 1000, method: "cash" });
    const staff = await t.member("staff");
    expect((await t.balances(staff)).find((b) => b.clientId === c)).toBeUndefined(); // not their client
    const other = await setup();
    expect((await other.req("GET", `/client-balances?clientId=${c}`)).statusCode).toBe(404);
    expect((await t.req("GET", "/client-balances?clientId=nope")).statusCode).toBe(404);
  });
});

describe("importing what clients owe from QuickBooks", () => {
  it("makes one carried-over invoice per client, once, that can be paid but isn't income here", async () => {
    const t = await setup();
    const org = await t.client("Riverside Co.");
    const sam = await t.client("Sam Lee");
    const r = await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: org, amountCents: 45000 }, { clientId: sam, amountCents: 6000 }] });
    expect(r.json()).toEqual({ imported: 2, skipped: [], totalCents: 51000 });
    expect(await t.one(org)).toMatchObject({ owedCents: 45000, openInvoices: 1 });

    const invoices = (await t.req("GET", `/invoices?client=${org}`)).json().invoices;
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ number: 1, opening: true, balanceCents: 45000 });
    const view = (await t.req("GET", `/invoices/${invoices[0].id}`)).json();
    expect(view.lines[0]).toMatchObject({ description: "Balance carried over from QuickBooks", amountCents: 45000 });
    // The next invoice number carries on after the imported ones.
    const next = (await t.req("POST", "/invoices", { clientId: org, invoiceDate: today(), termsDays: 15, lines: [{ description: "Visit", quantityHundredths: 100, unitCents: 1000, taxable: false }] })).json().id;
    expect((await t.req("POST", `/invoices/${next}/send`, { how: "mark" })).json().number).toBe(3);

    // The same file again changes nothing.
    expect((await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: org, amountCents: 45000 }] })).json()).toEqual({ imported: 0, skipped: [org], totalCents: 0 });
    // It can't be edited, only voided (then imported again).
    expect((await t.req("PUT", `/invoices/${invoices[0].id}`, { clientId: org, invoiceDate: today(), termsDays: 0, lines: [{ description: "x", quantityHundredths: 100, unitCents: 1, taxable: false }] })).statusCode).toBe(409);

    // Paid: money in, but not income (it was income in QuickBooks). Only the new $10 invoice is income.
    expect((await t.req("POST", `/invoices/${invoices[0].id}/payments`, { paidDate: today(), amountCents: 45000, method: "check" })).statusCode).toBe(201);
    expect(await t.one(org)).toMatchObject({ owedCents: 1000 });
    expect((await t.report("profit-loss")).summary[0].cents).toBe(1000);
    expect((await t.report("money-in-out")).summary[0].cents).toBe(45000);
  });

  it("checks the date, the clients and who may import", async () => {
    const t = await setup();
    const c = await t.client("Jamie Rivera");
    expect((await t.req("POST", "/balances/import-owed", { asOf: tomorrow(), entries: [{ clientId: c, amountCents: 100 }] })).statusCode).toBe(400);
    expect((await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: c, amountCents: 100 }, { clientId: c, amountCents: 200 }] })).statusCode).toBe(400);
    const other = await setup();
    const theirs = await other.client("Not Yours");
    expect((await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: theirs, amountCents: 100 }] })).statusCode).toBe(400);
    const desk = await t.member("front_desk");
    expect((await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: c, amountCents: 100 }] }, desk)).statusCode).toBe(403);
    // The front desk can see balances, though.
    expect((await t.req("GET", `/client-balances?clientId=${c}`, undefined, desk)).statusCode).toBe(200);
  });
});
