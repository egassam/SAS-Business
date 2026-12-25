import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { newBusiness, setupApp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

// Fake data only.
describe("sales already in the business's other books", () => {
  it("leaves out individual sales only, keeps receipts and packages, gift certificates and credit, and puts them back", async () => {
    const b = await newBusiness(app, db, { name: "Two Books Massage", templateId: "massage" });
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [b.id]);
    const ok = async (method: "GET" | "POST" | "PUT", url: string, body?: object) => {
      const r = await b.req(method, url, body);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const today = new Date().toISOString().slice(0, 10);
    const jan1 = `${today.slice(0, 4)}-01-01`;
    const clientId = await b.client();
    const sale = async (cents: number, method: string, extra: object = {}) =>
      (await ok("POST", "/sales", { lines: [{ kind: "custom", name: "Fake massage", unitCents: cents, quantity: 1, taxable: false }], payments: [{ method, amountCents: cents }], ...extra })).id as string;
    const plain = await sale(10000, "cash", { clientId });
    const refunded = await sale(8000, "venmo");
    await ok("POST", `/sales/${refunded}/refund`, { method: "venmo", amountCents: 3000 });
    // One that sells a gift certificate, and one paid partly with credit.
    const gift = (await ok("POST", "/sales", { lines: [{ kind: "gift", name: "Gift certificate", unitCents: 5000, quantity: 1, taxable: false, gift: { recipientName: "Fake Friend", fromName: "Fake Sender", design: "classic", deliver: "print" } }], payments: [{ method: "cash", amountCents: 5000 }] })).id as string;
    await ok("POST", `/clients/${clientId}/credit`, { kind: "received", amountCents: 2000, method: "cash" });
    const credit = await sale(2000, "credit", { clientId });

    const report = async () => {
      const s = (await ok("GET", `/sales?from=${today}&to=${today}`)) as { sales: unknown[]; summary: { count: number; netCents: number } };
      const check = await ok("GET", `/ledger/check?from=${jan1}&to=${today}`);
      const tb = (await ok("GET", `/ledger/trial-balance?through=${today}&basis=cash`)).rows as Array<{ id: string; code: string; debitCents: number; creditCents: number }>;
      const cash = tb.find((r) => r.code === "1050");
      return { listed: s.sales.length, count: s.summary.count, net: s.summary.netCents, ok: check.ok, income: check.rows.find((r: { label: string }) => r.label === "Income").reports, drawer: cash ? cash.debitCents - cash.creditCents : 0 };
    };
    const start = await report();
    expect(start).toMatchObject({ listed: 4, count: 4, ok: true, drawer: 17000 });

    const list = async () => (await ok("GET", `/left-out-sales?from=${today}&to=${today}`)).sales as Array<{ id: string; keep: string | null; leftOut: boolean }>;
    const seen = Object.fromEntries((await list()).map((s) => [s.id, s.keep]));
    expect(seen).toEqual({ [plain]: null, [refunded]: null, [gift]: "gift", [credit]: "credit" });
    // Never a protected one, never part of a list, never somebody else's.
    expect((await b.req("POST", "/left-out-sales", { leaveOut: true, ids: [plain, gift] })).statusCode).toBe(409);
    const other = await newBusiness(app, db, { name: "Other Fake Massage", templateId: "massage" });
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [other.id]);
    expect((await other.req("POST", "/left-out-sales", { leaveOut: true, ids: [plain] })).statusCode).toBe(409);
    expect(await report()).toEqual(start);
    const manager = await b.member("manager");
    expect((await b.req("GET", `/left-out-sales?from=${today}&to=${today}`, undefined, manager.cookie)).statusCode).toBe(403);

    await ok("POST", "/left-out-sales", { leaveOut: true, ids: [plain, refunded] });
    const after = await report();
    expect(after).toMatchObject({ listed: 4, count: 2, ok: true, drawer: 7000, income: start.income - 15000, net: start.net - 15000 });
    expect((await ok("GET", `/ledger/trial-balance?through=${today}&basis=accrual`)).rows.find((r: { code: string }) => r.code === "4800")?.creditCents).toBe(2000);
    // The receipt stays; a refund waits until it's put back; doing it twice is refused.
    expect(await ok("GET", `/sales/${plain}`)).toMatchObject({ leftOut: true, totalCents: 10000 });
    expect((await b.req("POST", `/sales/${plain}/refund`, { method: "cash", amountCents: 100 })).statusCode).toBe(409);
    expect((await b.req("POST", "/left-out-sales", { leaveOut: true, ids: [plain] })).statusCode).toBe(409);

    // Closed books don't change.
    await db.query("UPDATE ledger_settings SET closed_through = $2 WHERE business_id = $1", [b.id, today]);
    expect((await b.req("POST", "/left-out-sales", { leaveOut: false, ids: [plain, refunded] })).statusCode).toBe(409);
    await db.query("UPDATE ledger_settings SET closed_through = NULL WHERE business_id = $1", [b.id]);
    await ok("POST", "/left-out-sales", { leaveOut: false, ids: [plain, refunded] });
    expect(await report()).toEqual(start);
    expect((await b.audits("sale.leave_out")).length).toBe(2);
    expect((await b.audits("sale.put_back")).length).toBe(2);
  });

  it("leaves out expenses too, and their bank lines stay done instead of being entered twice by a rule", async () => {
    const b = await newBusiness(app, db, { name: "Two Books Spa", templateId: "massage" });
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [b.id]);
    const ok = async (method: "GET" | "POST" | "PUT", url: string, body?: object) => {
      const r = await b.req(method, url, body);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const today = new Date().toISOString().slice(0, 10);
    const days = `from=${today}&to=${today}`;
    const checking = (await ok("GET", "/ledger/accounts")).accounts.find((a: { key: string }) => a.key === "checking").id as string;
    const typed = (await ok("POST", "/expenses", { date: today, category: "supplies", amountCents: 4000, method: "bank", vendor: "Fake Oils" })).id as string;
    await ok("POST", "/sales", { lines: [{ kind: "custom", name: "Fake massage", unitCents: 9000, quantity: 1, taxable: false }], payments: [{ method: "venmo", amountCents: 9000 }] });
    // One line matches the typed expense, one the sale, and one is sorted as an expense with a rule.
    const line = (amountCents: number, description: string) => ({ date: today, amountCents, description, ref: null });
    await ok("POST", "/bank/import", { accountId: checking, lines: [line(-4000, "FAKE OILS"), line(9000, "FAKE VENMO CASHOUT"), line(-7000, "FAKE LANDLORD")] });
    const lines = async (show: string) => (await ok("GET", `/bank/lines?accountId=${checking}&show=${show}`)).lines as Array<{ id: string; description: string; status: string }>;
    const rent = (await lines("open")).find((l) => l.description === "FAKE LANDLORD")!;
    await ok("POST", `/bank/lines/${rent.id}/sort`, { action: { kind: "expense", category: "rent" }, rule: { text: "fake landlord", direction: "out" } });
    expect(await lines("open")).toEqual([]);
    const spent = async () => (await ok("GET", `/ledger/check?${days}`)) as { ok: boolean; rows: Array<{ label: string; reports: number }> };
    const of = (c: { rows: Array<{ label: string; reports: number }> }) => c.rows.find((r) => r.label === "Expenses")!.reports;
    const before = await spent();
    expect([before.ok, of(before)]).toEqual([true, 11000]);

    const list = await ok("GET", `/left-out-sales?${days}`);
    expect(list.expenses).toHaveLength(2);
    const ids = list.expenses.map((x: { id: string }) => x.id);
    await ok("POST", "/left-out-sales", { kind: "expense", leaveOut: true, ids });
    await ok("POST", "/left-out-sales", { leaveOut: true, ids: list.sales.map((x: { id: string }) => x.id) });
    const after = await spent();
    expect([after.ok, of(after)]).toEqual([true, 0]);
    const shown = await ok("GET", `/expenses?${days}`);
    expect([shown.expenses.length, shown.totalCents]).toEqual([2, 0]);
    // Still done, so nothing is sorted a second time.
    expect(await lines("open")).toEqual([]);
    expect(await lines("all")).toHaveLength(3);
    expect((await ok("GET", `/expenses?${days}`)).expenses).toHaveLength(2);
    expect((await b.req("PUT", `/expenses/${typed}`, { date: today, category: "supplies", amountCents: 1, method: "bank" })).statusCode).toBe(409);

    await ok("POST", "/left-out-sales", { kind: "expense", leaveOut: false, ids });
    const back = await spent();
    expect([back.ok, of(back)]).toEqual([true, 11000]);
    expect(await lines("open")).toEqual([]);
    // One on a reconciled statement stays.
    await ok("POST", "/left-out-sales", { leaveOut: false, ids: list.sales.map((x: { id: string }) => x.id) });
    await ok("POST", "/bank/reconcile", { accountId: checking, date: today, endingCents: -2000 });
    expect((await ok("GET", `/left-out-sales?${days}`)).expenses.map((x: { keep: string }) => x.keep)).toEqual(["reconciled", "reconciled"]);
    expect((await b.req("POST", "/left-out-sales", { kind: "expense", leaveOut: true, ids })).statusCode).toBe(409);
  });
});
