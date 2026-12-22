import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { stripeApi } from "../src/stripe.js";
import { stateCode, syncAllSoftware } from "../src/software-sync.js";
import type { FieldCrypto } from "../src/crypto.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for a software company's own Stripe account. Fake keys, fake companies, fake people.
const KEY = "sk_test_software";
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);
/** A time `n` days ago, at noon UTC (the same date in Chicago). */
const ago = (n: number) => Math.floor(Date.parse(`${new Date((now - n * DAY) * 1000).toISOString().slice(0, 10)}T12:00:00Z`) / 1000);
const ymd = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

const products = [{ id: "prod_basic", name: "Basic" }, { id: "prod_pro", name: "Pro" }];
const customers = [
  { id: "cus_1", name: "Lakeside Yoga", email: "owner@lakeside.example", created: ago(200), address: { country: "US", state: "KS" } },
  { id: "cus_2", name: "Bluebonnet Spa", email: "hi@bluebonnet.example", created: ago(100), address: { country: "US", state: "Texas" } },
  { id: "cus_3", name: "Golden Gate Gym", email: "team@ggg.example", created: ago(20), address: { country: "US", state: "CA" } },
  { id: "cus_4", name: "Prairie Pilates", email: "pp@prairie.example", created: ago(90), address: { country: "US", state: "KS" } },
  { id: "cus_5", name: "Never Paid", email: "np@example.com", created: ago(5), address: null },
];
const price = (product: string, amount: number, interval: "month" | "year") => ({ id: `price_${product}_${interval}`, unit_amount: amount, product, nickname: null, recurring: { interval, interval_count: 1 } });
const subscriptions = [
  // Monthly Basic for 200 days.
  { id: "sub_1", customer: "cus_1", status: "active", created: ago(200), start_date: ago(200), trial_end: null, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: price("prod_basic", 4900, "month"), current_period_end: now + 20 * DAY }] } },
  // Yearly Pro for 2 seats, paid 100 days ago.
  { id: "sub_2", customer: "cus_2", status: "active", created: ago(100), start_date: ago(100), trial_end: null, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 2, price: price("prod_pro", 60000, "year"), current_period_end: now + 265 * DAY }] } },
  // On a free trial.
  { id: "sub_3", customer: "cus_3", status: "trialing", created: ago(20), start_date: ago(20), trial_end: now + 10 * DAY, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: price("prod_basic", 4900, "month"), current_period_end: now + 10 * DAY }] } },
  // Card failed.
  { id: "sub_4", customer: "cus_4", status: "past_due", created: ago(90), start_date: ago(90), trial_end: null, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: price("prod_basic", 4900, "month"), current_period_end: now + 2 * DAY }] } },
  // A sign-up that was never finished.
  { id: "sub_5", customer: "cus_5", status: "incomplete_expired", created: ago(5), start_date: ago(5), trial_end: null, ended_at: ago(4), cancel_at_period_end: false, items: { data: [{ quantity: 1, price: price("prod_basic", 4900, "month") }] } },
];
const inv = (id: string, customer: string, sub: string | null, status: string, sub_cents: number, tax: number, created: number, periodEnd: number, extra: object = {}) => ({
  id, customer, status, created, subtotal: sub_cents, total: sub_cents + tax, total_excluding_tax: sub_cents, amount_paid: status === "paid" ? sub_cents + tax : 0,
  total_taxes: tax ? [{ amount: tax }] : [], attempted: status !== "draft", status_transitions: { paid_at: status === "paid" ? created : null },
  parent: sub ? { subscription_details: { subscription: sub } } : null, lines: { data: [{ period: { start: created, end: periodEnd } }] },
  customer_address: (customers.find((c) => c.id === customer)?.address as object | null) ?? null, ...extra,
});
const invoices = [
  inv("in_1", "cus_1", "sub_1", "paid", 4900, 0, ago(3), ago(3) + 30 * DAY),
  inv("in_2", "cus_1", "sub_1", "paid", 4900, 0, ago(33), ago(33) + 30 * DAY),
  inv("in_3", "cus_2", "sub_2", "paid", 120000, 9000, ago(100), ago(100) + 365 * DAY),
  inv("in_4", "cus_4", "sub_4", "open", 4900, 0, ago(2), ago(2) + 30 * DAY),
  inv("in_5", "cus_4", "sub_4", "paid", 4900, 0, ago(32), ago(32) + 30 * DAY),
  inv("in_6", "cus_5", "sub_5", "draft", 4900, 0, ago(5), ago(5) + 30 * DAY),
  // The old (Stripe before 2025) way of naming the subscription.
  inv("in_7", "cus_4", null, "paid", 4900, 0, ago(62), ago(62) + 30 * DAY, { subscription: "sub_4", customer_address: { country: "US", state: "ks" } }),
];
const balance = [
  { id: "txn_1", type: "charge", amount: 4900, fee: 172, created: ago(3), reporting_category: "charge" },
  { id: "txn_2", type: "charge", amount: 129000, fee: 3771, created: ago(100), reporting_category: "charge" },
  { id: "txn_3", type: "refund", amount: -1000, fee: 0, created: ago(1), reporting_category: "refund" },
  { id: "txn_4", type: "stripe_fee", amount: -50, fee: 0, created: ago(1), reporting_category: "fee" },
];
const calls: Array<{ path: string; q: URLSearchParams }> = [];
let keyWorks = true;
let server: Server;
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

function page<T extends { id: string; created?: number }>(rows: T[], q: URLSearchParams, size = 100) {
  const gte = q.get("created[gte]");
  let list = gte ? rows.filter((r) => (r.created ?? 0) >= Number(gte)) : rows;
  const after = q.get("starting_after");
  if (after) list = list.slice(list.findIndex((r) => r.id === after) + 1);
  const n = Math.min(size, Number(q.get("limit") ?? 10));
  return { data: list.slice(0, n), has_more: list.length > n };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (!keyWorks || req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { type: "invalid_request_error", message: `Invalid API Key provided: ${KEY}` } });
      const url = new URL(req.url!, "http://x");
      calls.push({ path: url.pathname, q: url.searchParams });
      if (url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      if (url.pathname === "/v1/products") return send(200, page(products, url.searchParams));
      // Two at a time, to page through.
      if (url.pathname === "/v1/customers") return send(200, page(customers, url.searchParams, 2));
      if (url.pathname === "/v1/subscriptions") return send(200, page(subscriptions, url.searchParams));
      if (url.pathname === "/v1/invoices") return send(200, page(invoices, url.searchParams, 3));
      if (url.pathname === "/v1/balance_transactions") return send(200, page(balance, url.searchParams));
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await app.close();
  await db.end();
});

async function company() {
  const owner = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "Acme Apps", templateId: "software", timezone: "America/Chicago", state: "KS" } })).json().id as string;
  const as = (cookie: string) => (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [id, userId, role]);
    return as(u.cookie);
  };
  return { id, req: as(owner.cookie), member };
}

describe("software company module", () => {
  it("is a business type with its own tools; only the owner and bookkeeper see it, and it needs Stripe connected", async () => {
    const t = await company();
    const b = (await t.req("GET", "")).json();
    expect(b.modules).toEqual(["software", "accounting", "marketing"]);
    expect(b.healthcare).toBe(false);
    const admin = await t.member("admin");
    const bookkeeper = await t.member("bookkeeper");
    expect((await admin("GET", "/software")).statusCode).toBe(403);
    expect((await bookkeeper("GET", "/software")).statusCode).toBe(200);
    const o = (await t.req("GET", "/software")).json();
    expect(o).toMatchObject({ connected: false, canConnect: true, syncedAt: null });
    expect((await bookkeeper("GET", "/software")).json().canConnect).toBe(false);
    expect((await t.req("POST", "/software/sync")).json().message).toBe("Connect your Stripe account first.");
    // With the tool turned off, it isn't there.
    await t.req("PUT", "/modules", { modules: ["accounting"] });
    expect((await t.req("GET", "/software")).statusCode).toBe(404);
  });

  it("reads all of Stripe's history, keeps names and emails encrypted, and gives the numbers, customers and sales by state", async () => {
    const t = await company();
    expect((await t.req("PUT", "/stripe", { publishableKey: "pk_test_software", secretKey: KEY })).statusCode).toBe(200);
    calls.length = 0;
    const synced = await t.req("POST", "/software/sync");
    expect(synced.statusCode).toBe(200);
    expect(synced.json()).toMatchObject({ customers: 5, subscriptions: 5, invoices: 6 });
    // Paged through, and the first read has no date limits.
    expect(calls.filter((c) => c.path === "/v1/customers")).toHaveLength(3);
    expect(calls.find((c) => c.path === "/v1/invoices")!.q.get("created[gte]")).toBeNull();
    expect(calls.find((c) => c.path === "/v1/subscriptions")!.q.get("status")).toBe("all");
    const raw = JSON.stringify((await db.query("SELECT * FROM software_customers WHERE business_id = $1", [t.id])).rows);
    expect(raw).not.toContain("Lakeside");
    expect(raw).not.toContain("lakeside.example");

    const o = (await t.req("GET", "/software")).json();
    expect(o).toMatchObject({ connected: true, testMode: true, syncError: null, historyDone: true, basis: "accrual" });
    // Paying now: Basic 49 + Pro 1,200 a year (100 a month) + the failed card's Basic 49.
    expect(o.now).toMatchObject({ mrrCents: 4900 + 10000 + 4900, subscribers: 3, trialing: 1, pastDue: 1, failedInvoices: 1 });
    expect(o.months).toHaveLength(12);

    const c = (await t.req("GET", "/software/customers")).json().customers;
    expect(c.map((x: { name: string }) => x.name)).toEqual(["Prairie Pilates", "Bluebonnet Spa", "Lakeside Yoga", "Golden Gate Gym"]);
    const pp = c[0];
    expect(pp).toMatchObject({ state: "KS", failedPayments: 1, payments: 2, paidCents: 9800, subscription: { status: "past_due", plan: "Basic" } });
    expect(c[1]).toMatchObject({ email: "hi@bluebonnet.example", state: "TX", paidCents: 120000, subscription: { plan: "Pro x 2", interval: "year", monthlyCents: 10000 } });
    expect(c[3].subscription.status).toBe("trialing");

    const s = (await t.req("GET", "/software/states")).json();
    const st = (code: string) => s.states.find((x: { code: string }) => x.code === code);
    expect(s.states).toHaveLength(51);
    expect(st("KS")).toMatchObject({ level: "home", last12Cents: 4900 * 4, last12Sales: 4 });
    expect(st("TX")).toMatchObject({ level: "under", last12Cents: 120000, threshold: "$500,000" });
    expect(st("OR").level).toBe("no_tax");
    expect(stateCode("Texas")).toBe("TX");

    // Every read is in the activity log, with counts only.
    const audit = (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'software.%'", [t.id])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["software.sync", "software.view"]));
    expect(JSON.stringify(audit)).not.toMatch(/Lakeside|Bluebonnet|example/);
  });

  it("keeps the books: monthly payments when paid, yearly ones spread over 12 months, refunds off, Stripe's fees as bank fees", async () => {
    const t = await company();
    await t.req("PUT", "/stripe", { publishableKey: "pk_test_software", secretKey: KEY });
    await t.req("POST", "/software/sync");
    const from = ymd(ago(100)), to = ymd(ago(0));
    const pl = (await t.req("GET", `/reports/profit-loss?from=${from}&to=${to}`)).json();
    const income = pl.tables.find((x: { caption: string }) => x.caption === "Income").rows.map((r: { cells: [string, number] }) => r.cells);
    const line = (name: string) => income.find((c: [string, number]) => c[0] === name)?.[1];
    // The yearly 1,200 counts 100 a month: the months that have started since it was paid (4, or 5 by the calendar).
    const yearly = line("Software subscriptions") - 4900 * 4;
    expect([40000, 50000]).toContain(yearly);
    expect(line("Software subscription refunds")).toBe(-1000);
    const expenses = pl.tables.find((x: { caption: string }) => x.caption === "Expenses").rows.map((r: { cells: [string, number] }) => r.cells);
    expect(expenses.find((c: [string, number]) => c[0] === "Bank and card fees")[1]).toBe(172 + 3771 + 50);
    const held = pl.tables.find((x: { caption: string }) => x.caption === "Collected but not income").rows.map((r: { cells: [string, number] }) => r.cells);
    expect(held.find((c: [string, number]) => c[0] === "Software subscriptions paid ahead (owed until earned)")[1]).toBe(120000 - yearly);
    expect(held.find((c: [string, number]) => c[0].startsWith("Sales tax"))[1]).toBe(9000);
    // Cash basis: the whole year on the day it was paid.
    await t.req("PUT", "/accounting-basis", { basis: "cash" });
    const cash = (await t.req("GET", `/reports/profit-loss?from=${from}&to=${to}`)).json();
    const cashIncome = cash.tables.find((x: { caption: string }) => x.caption === "Income").rows.find((r: { cells: [string, number] }) => r.cells[0] === "Software subscriptions").cells[1];
    expect(cashIncome).toBe(120000 + 4900 * 4);
  });

  it("shows software payments in Money in and out and the Sales tax report", async () => {
    const t = await company();
    await t.req("PUT", "/stripe", { publishableKey: "pk_test_software", secretKey: KEY });
    await t.req("POST", "/software/sync");
    const range = `?from=${ymd(ago(105))}&to=${ymd(ago(0))}`;
    type Doc = { summary: Array<{ label: string; cents: number }>; notes: string[]; tables: Array<{ caption: string; rows: Array<{ cells: Array<string | number> }> }> };
    const table = (d: Doc, caption: string) => d.tables.find((x) => x.caption.startsWith(caption))!.rows.map((r) => r.cells);
    const money = (await t.req("GET", `/reports/money-in-out${range}`)).json() as Doc;
    const fees = 172 + 3771 + 50;
    // Four monthly payments and the yearly one with its tax; $10 refunded.
    expect(table(money, "By payment method")).toContainEqual(["Software subscriptions (Stripe)", 4900 * 4 + 129000, 1000, fees, 4900 * 4 + 129000 - 1000 - fees]);
    expect(money.summary[0]!.cents).toBe(4900 * 4 + 129000);
    const tax = (await t.req("GET", `/reports/sales-tax${range}`)).json() as Doc;
    expect(tax.summary.map((s) => s.cents)).toEqual([9000, 120000, 4900 * 4]);
    expect(table(tax, "Software subscriptions by state")).toEqual([["KS", 0, 4900 * 4, 0], ["TX", 120000, 0, 9000], ["Total", 120000, 4900 * 4, 9000]]);
    // Nobody else's reports change.
    const other = await company();
    const none = (await other.req("GET", `/reports/sales-tax${range}`)).json() as Doc;
    expect(none.tables).toHaveLength(1);
    expect(none.notes.join(" ")).not.toContain("Software");
  });

  it("reads only what's new after the first time, on its own every 6 hours, and says in plain words when the key stops working", async () => {
    const t = await company();
    await t.req("PUT", "/stripe", { publishableKey: "pk_test_software", secretKey: KEY });
    await t.req("POST", "/software/sync");
    calls.length = 0;
    await t.req("POST", "/software/sync");
    expect(Number(calls.find((c) => c.path === "/v1/invoices")!.q.get("created[gte]"))).toBeGreaterThan(now - 61 * DAY);
    expect(Number(calls.find((c) => c.path === "/v1/balance_transactions")!.q.get("created[gte]"))).toBe(ago(1) - 2 * DAY);
    expect(Number((await db.query("SELECT COUNT(*) AS n FROM software_balance WHERE business_id = $1", [t.id])).rows[0].n)).toBe(4);

    // Background: due once 6 hours have passed.
    await db.query("UPDATE businesses SET software_synced_at = now() - interval '7 hours' WHERE id = $1", [t.id]);
    keyWorks = false;
    const bg = await syncAllSoftware(db, crypto, stripeApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), 100);
    keyWorks = true;
    expect(bg.failed).toBeGreaterThanOrEqual(1);
    const o = (await t.req("GET", "/software")).json();
    expect(o.syncError).toBe("Stripe didn't accept the connected key. Connect Stripe again with a current key.");
    expect(o.syncError).not.toContain(KEY);
    // The numbers from the last good read stay.
    expect(o.now.subscribers).toBe(3);
  });
});
