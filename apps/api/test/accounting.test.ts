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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  await req("PUT", "/pos/settings", { taxRateBps: 1000, venmoUsername: "", cashtag: "" });
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
  const massage = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  const tenPack = (await req("POST", "/package-types", { name: "10-pack", sessions: 10, priceCents: 80000 })).json().id;
  return { businessId, base, req, clientId, massage, tenPack, cookie };
}

const report = async (t: Awaited<ReturnType<typeof setup>>, id: string) => {
  const r = await t.req("GET", `/reports/${id}?from=${today()}&to=${today()}`);
  expect(r.statusCode).toBe(200);
  return r.json();
};
const row = (doc: { tables: Array<{ caption: string; rows: Array<{ cells: unknown[] }> }> }, caption: string, label: string) =>
  doc.tables.find((x) => x.caption === caption)!.rows.find((r) => r.cells[0] === label)?.cells;

describe("accounting", () => {
  it("adds, changes and removes expenses, encrypted at rest", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/expenses", { date: today(), category: "supplies", amountCents: 4599, method: "card", vendor: "Massage Warehouse", note: "Oil and linens" })).json().id;
    expect((await t.req("POST", "/expenses", { date: today(), category: "nope", amountCents: 100, method: "card" })).statusCode).toBe(400);
    expect((await t.req("POST", "/expenses", { date: today(), category: "rent", amountCents: 0, method: "card" })).statusCode).toBe(400);
    const stored = (await db.query("SELECT vendor_enc, note_enc FROM expenses WHERE id = $1", [id])).rows[0];
    expect(stored.vendor_enc).not.toContain("Warehouse");
    expect(stored.note_enc).not.toContain("linens");
    expect((await t.req("PUT", `/expenses/${id}`, { date: today(), category: "supplies", amountCents: 5000, method: "cash", vendor: "Massage Warehouse", note: "" })).statusCode).toBe(200);
    let list = (await t.req("GET", `/expenses?from=${today()}&to=${today()}`)).json();
    expect(list).toMatchObject({ totalCents: 5000, expenses: [{ id, amountCents: 5000, method: "cash", vendor: "Massage Warehouse", note: "" }] });
    expect((await t.req("DELETE", `/expenses/${id}`)).statusCode).toBe(200);
    list = (await t.req("GET", `/expenses?from=${today()}&to=${today()}`)).json();
    expect(list.expenses).toEqual([]);
    expect((await db.query("SELECT deleted_at FROM expenses WHERE id = $1", [id])).rows[0].deleted_at).not.toBeNull();
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE resource_id = $1 ORDER BY seq", [id])).rows;
    expect(audit.map((a) => a.action)).toEqual(["expense.create", "expense.update", "expense.delete"]);
    expect(JSON.stringify(audit)).not.toContain("Warehouse");
    // Another business can't see or change it.
    const other = await setup();
    expect((await other.req("PUT", `/expenses/${id}`, { date: today(), category: "rent", amountCents: 1, method: "cash" })).statusCode).toBe(404);
  });

  it("profit and loss: earned income, packages owed, tax and tips kept out, refunds split", async () => {
    const t = await setup();
    // A $90 massage with a $10 taxable product and a $15 tip, by cash: total 90 + 10 + 1 tax + 15 = 116.
    const visit = (
      await t.req("POST", "/sales", {
        clientId: t.clientId,
        lines: [
          { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false, serviceId: t.massage },
          { kind: "product", name: "Massage oil", unitCents: 1000, quantity: 1, taxable: true },
        ],
        tipCents: 1500,
        payments: [{ method: "cash", amountCents: 11600 }],
      })
    ).json();
    expect(visit.totalCents).toBe(11600);
    // A 10-pack by Venmo: money in, but owed.
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [{ kind: "package", name: "10-pack", unitCents: 80000, quantity: 1, taxable: false, packageTypeId: t.tenPack }], payments: [{ method: "venmo", amountCents: 80000 }] });
    const pkg = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    // One session used for a massage (income $80 earned from the package).
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [{ kind: "service", name: "60-minute massage", unitCents: 8000, quantity: 1, taxable: false, serviceId: t.massage }], payments: [{ method: "package", amountCents: 8000, clientPackageId: pkg.id }] });
    // Half of the first sale refunded in cash ($58: income 48.99... split by share).
    expect((await t.req("POST", `/sales/${visit.id}/refund`, { method: "cash", amountCents: 5800 })).statusCode).toBe(201);
    await t.req("POST", "/expenses", { date: today(), category: "rent", amountCents: 30000, method: "bank" });

    const doc = await report(t, "profit-loss");
    const tip = Math.floor((5800 * 1500) / 11600);
    const tax = Math.floor((5800 * 100) / 11600);
    const refundIncome = 5800 - tip - tax;
    expect(row(doc, "Income", "Services")![1]).toBe(17000);
    expect(row(doc, "Income", "Products")![1]).toBe(1000);
    expect(row(doc, "Income", "Refunds")![1]).toBe(-refundIncome);
    const income = 18000 - refundIncome;
    expect(row(doc, "Income", "Total income")![1]).toBe(income);
    expect(row(doc, "Expenses", "Rent or space")![1]).toBe(30000);
    expect(doc.summary).toEqual([
      { label: "Income", cents: income },
      { label: "Expenses", cents: 30000 },
      { label: "Loss", cents: income - 30000, tone: "bad" },
    ]);
    expect(row(doc, "Collected but not income", "Sales tax collected (owed to the government)")![1]).toBe(100 - tax);
    expect(row(doc, "Collected but not income", "Tips (belong to the person who earned them)")![1]).toBe(1500 - tip);
    expect(row(doc, "Collected but not income", "Packages sold (owed to clients until used)")![1]).toBe(80000);

    // Money in and out: cash 116 - 58 refunded; Venmo 800; rent 300 by bank.
    const money = await report(t, "money-in-out");
    expect(row(money, "By payment method", "Cash")).toEqual(["Cash", 11600, 5800, 0, 5800]);
    expect(row(money, "By payment method", "Venmo")).toEqual(["Venmo", 80000, 0, 0, 80000]);
    expect(row(money, "By payment method", "Bank transfer")).toEqual(["Bank transfer", 0, 0, 30000, -30000]);
    expect(money.summary[2]).toEqual({ label: "Net change", cents: 11600 + 80000 - 5800 - 30000, tone: "good" });

    // Sales tax: taxable 10.00, tax 1.00 less the refunded share.
    const taxDoc = await report(t, "sales-tax");
    expect(taxDoc.summary[0]).toEqual({ label: "Sales tax to pay", cents: 100 - tax });
    expect(taxDoc.summary[1]).toEqual({ label: "Taxable sales", cents: 1000 });

    // Items.
    const items = await report(t, "sales-by-item");
    expect(items.tables[0].rows.find((r: { cells: unknown[] }) => r.cells[0] === "60-minute massage").cells).toEqual(["60-minute massage", "Service", 2, 17000, 0, 17000]);
    expect(items.summary[1]).toEqual({ label: "Number of sales", cents: 3, count: true });

    // Tips by person.
    const tips = await report(t, "tips");
    expect(tips.tables[0].rows[0].cells.slice(1)).toEqual([1, 1500, -tip, 1500 - tip]);

    // Owed: 9 sessions left of the 10-pack.
    const owed = await report(t, "owed");
    expect(owed.summary[1]).toEqual({ label: "Unused packages", cents: 72000 });
    expect(row(owed, "During this period", "Packages")).toEqual(["Packages", 80000, 8000, 0, 0]);

    // Month by month, and top clients.
    const monthly = (await t.req("GET", `/reports/monthly?from=${today().slice(0, 8)}01&to=${today()}`)).json();
    expect(monthly.tables[0].rows.at(-1).cells).toEqual(["Total", income, 30000, income - 30000, 3]);
    expect(monthly.chart.series[0].values).toEqual([income]);
    const top = await report(t, "top-clients");
    expect(top.tables[0].rows[0].cells.slice(0, 4)).toEqual(["Jamie Rivera", 0, 3, 11600 - 1500 + 80000 + 8000 - 5800]);

    // Every view is audited without amounts or names.
    const views = (await db.query("SELECT metadata FROM audit_events WHERE action = 'report.view' AND business_id = $1", [t.businessId])).rows;
    expect(views.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(views)).not.toContain("Jamie");
  });

  it("checks permissions and periods", async () => {
    const t = await setup();
    const other = await setup();
    expect((await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`, undefined, other.cookie)).statusCode).toBe(404); // not a member: not revealed
    expect((await t.req("GET", `/reports/nope?from=${today()}&to=${today()}`)).statusCode).toBe(404);
    expect((await t.req("GET", "/reports/profit-loss?from=2020-01-01&to=2026-01-01")).statusCode).toBe(400);
    expect((await t.req("GET", "/reports/profit-loss?from=2026-02-01&to=2026-01-01")).statusCode).toBe(400);
  });
});
