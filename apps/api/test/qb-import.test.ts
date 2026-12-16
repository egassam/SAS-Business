import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Bringing a fake business over from QuickBooks. Fake data only.
let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function business(name: string) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const req = as(cookie);
  const ok = async (method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => {
    const r = await req(method, url, payload);
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, userId, role]);
    return as(u.cookie);
  };
  const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
  const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string; name: string }>;
  const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
  return { businessId, req, ok, member, day, acct };
}

type TbRow = { name: string; debitCents: number; creditCents: number };

describe("QuickBooks import (part 6)", () => {
  it("brings in accounts, opening balances, vendors, unpaid bills and invoices; skips repeats; undoes in one step", async () => {
    const { businessId, req, ok, member, day, acct } = await business("QB Fake Bodywork");
    const start = `${day.slice(0, 8)}01`;
    const books = () => req("GET", `/ledger/trial-balance?through=${day}&basis=accrual`).then((r) => r.json().rows as TbRow[]);
    const row = (rows: TbRow[], name: string) => rows.find((r) => r.name === name);

    // Two clients the unpaid invoices belong to (brought in by the client import as usual).
    const jamie = (await ok("POST", "/clients", { name: "Jamie Fakename" })).id as string;
    const pat = (await ok("POST", "/clients", { name: "Pat Testperson" })).id as string;

    const run = async () => {
      const q = (await ok("POST", "/qb-imports", { asOf: start })).id as string;
      const a = await ok("POST", `/qb-imports/${q}/accounts`, {
        withBalances: true,
        accounts: [
          { name: "Checking", accountId: acct("checking"), cents: 520000 },
          { name: "Accounts Receivable (A/R)", accountId: acct("receivable"), cents: 105000 },
          { name: "Massage Tables", number: "1550", accountId: null, type: "asset", cents: 240000 },
          { name: "Accounts Payable (A/P)", accountId: acct("payable"), cents: -30000 },
          { name: "Chase Ink Card", accountId: acct("credit_card"), cents: -45000 },
          { name: "Opening Balance Equity", accountId: acct("opening_equity"), cents: -95000 },
          { name: "Owner's Investment", accountId: acct("owner_investment"), cents: -500000 },
          { name: "Services", accountId: acct("sales_services"), cents: -900000 },
          { name: "Rent or Lease", accountId: acct("expense_rent"), cents: 600000 },
          { name: "Bank Fees", accountId: acct("expense_bank_fees"), cents: 105000 },
        ],
      });
      const v = await ok("POST", `/qb-imports/${q}/vendors`, { vendors: [{ name: "Linen Supply Co", email: "orders@linen.example", is1099: false }, { name: "Pat Helper", is1099: true, tin: "123-45-6789" }] });
      const b = await ok("POST", `/qb-imports/${q}/bills`, { bills: [{ vendor: "Linen Supply Co", number: "INV-88", date: "2026-11-10", dueDate: "2026-12-09", cents: 20000 }, { vendor: "Fake Water Co", number: "W1", date: "2026-11-15", dueDate: "2026-12-15", cents: 10000 }] });
      const i = await ok("POST", `/qb-imports/${q}/invoices`, {
        invoices: [
          { clientId: jamie, number: "1045", dueDate: "2026-11-30", cents: 60000 },
          { clientId: jamie, number: "1051", dueDate: start, cents: 40000 },
          { clientId: pat, number: "1040", dueDate: "2026-11-20", cents: 5000 },
        ],
      });
      return { q, a, v, b, i };
    };

    const first = await run();
    expect(first.a).toMatchObject({ added: 1, matched: 9, posted: true, foldedCents: 195000, receivableCents: 105000, payableCents: 30000 });
    expect(first.v).toEqual({ added: 2, skipped: 0 });
    expect(first.b).toEqual({ added: 2, skipped: 0, vendorsAdded: 1, totalCents: 30000 });
    expect(first.i).toEqual({ added: 3, skipped: 0, totalCents: 105000 });

    let rows = await books();
    expect(row(rows, "Checking")?.debitCents).toBe(520000);
    expect(row(rows, "Massage Tables")?.debitCents).toBe(240000);
    expect(row(rows, "Money clients owe")?.debitCents).toBe(105000);
    expect(row(rows, "Bills to pay")?.creditCents).toBe(30000);
    expect(row(rows, "Business credit card")?.creditCents).toBe(45000);
    expect(row(rows, "Retained earnings")?.creditCents).toBe(195000);
    expect(row(rows, "Owner's investment")?.creditCents).toBe(500000);
    expect(row(rows, "Opening balance equity")?.creditCents).toBe(95000);
    // Nothing from before the start counts in this year's Profit and loss, and the books still match it.
    expect(row(rows, "Service sales")).toBeUndefined();
    const check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    expect((await db.query("SELECT books_start FROM ledger_settings WHERE business_id = $1", [businessId])).rows[0].books_start).toBe(start);
    // The new account kept QuickBooks' number; names and numbers are encrypted.
    expect((await db.query("SELECT code FROM ledger_accounts WHERE business_id = $1 AND name = 'Massage Tables'", [businessId])).rows[0].code).toBe("1550");
    expect((await db.query("SELECT tin_last4, name_enc FROM vendors WHERE business_id = $1 AND tin_last4 IS NOT NULL", [businessId])).rows[0]).toMatchObject({ tin_last4: "6789" });
    expect(JSON.stringify((await db.query("SELECT name_enc, number_enc FROM vendors v JOIN bills b ON b.vendor_id = v.id WHERE v.business_id = $1", [businessId])).rows)).not.toMatch(/Linen|INV-88/);

    // Bills and invoices show up as owed; each can be paid as usual (and a paid bill is not an expense here).
    const bills = (await req("GET", "/bills?status=unpaid")).json().bills as Array<{ id: string; totalCents: number }>;
    expect(bills.map((x) => x.totalCents).sort()).toEqual([10000, 20000]);
    const invoices = (await db.query("SELECT id, due_date, import_ref FROM invoices WHERE business_id = $1 ORDER BY import_ref", [businessId])).rows;
    expect(invoices.map((x) => x.import_ref)).toEqual(["1040", "1045", "1051"]);
    expect(invoices[0].due_date).toBe("2026-11-20");

    // The same files again: opening balances replaced (not doubled), everything else skipped.
    const again = await run();
    expect(again.v).toEqual({ added: 0, skipped: 2 });
    expect(again.b).toEqual({ added: 0, skipped: 2, vendorsAdded: 0, totalCents: 0 });
    expect(again.i).toEqual({ added: 0, skipped: 3, totalCents: 0 });
    expect(again.a.added).toBe(0);
    rows = await books();
    expect(row(rows, "Checking")?.debitCents).toBe(520000);
    expect(row(rows, "Massage Tables")?.debitCents).toBe(240000);
    expect(row(rows, "Money clients owe")?.debitCents).toBe(105000);

    // A client brought over from a balance report isn't brought over again from unpaid invoices.
    const sam = (await ok("POST", "/clients", { name: "Sam Fakeperson" })).id as string;
    await ok("POST", "/balances/import-owed", { asOf: start, entries: [{ clientId: sam, amountCents: 7000 }] });
    expect((await ok("POST", `/qb-imports/${again.q}/invoices`, { invoices: [{ clientId: sam, number: "1060", dueDate: start, cents: 7000 }] })).skipped).toBe(1);

    // Pay one imported bill, then undo: refused until the payment is removed.
    const bill = bills.find((x) => x.totalCents === 10000)!;
    const pay = await ok("POST", `/bills/${bill.id}/payments`, { date: day, amountCents: 10000, accountId: acct("checking") });
    const pl = (await req("GET", `/reports/profit-loss?from=${start}&to=${day}`)).json();
    expect(JSON.stringify(pl)).not.toContain("100.00");
    expect((await req("POST", `/qb-imports/${first.q}/undo`)).statusCode).toBe(409);
    // The first import's things were brought in by it; the second one only replaced the opening balances.
    await ok("DELETE", `/bills/${bill.id}/payments/${pay.id}`);
    expect(await ok("POST", `/qb-imports/${again.q}/undo`)).toEqual({ invoices: 0, bills: 0, vendors: 0, accounts: 0, opening: true });
    rows = await books();
    expect(row(rows, "Checking")).toBeUndefined();
    expect(row(rows, "Money clients owe")?.debitCents).toBe(105000 + 7000);
    expect(await ok("POST", `/qb-imports/${first.q}/undo`)).toEqual({ invoices: 3, bills: 2, vendors: 3, accounts: 1, opening: false });
    rows = await books();
    expect(row(rows, "Money clients owe")?.debitCents).toBe(7000);
    expect(row(rows, "Bills to pay")).toBeUndefined();
    expect(row(rows, "Massage Tables")).toBeUndefined();
    expect((await req("POST", `/qb-imports/${first.q}/undo`)).statusCode).toBe(409);
    expect((await req("POST", `/qb-imports/${first.q}/vendors`, { vendors: [{ name: "X" }] })).statusCode).toBe(409);
    const list = (await req("GET", "/qb-imports")).json().imports;
    expect(list).toHaveLength(2);
    expect(list.every((x: { undone: boolean }) => x.undone)).toBe(true);
    expect((await req("GET", `/ledger/check?from=${start}&to=${day}`)).json().ok).toBe(true);

    // Who may: the bookkeeper brings in the books but not unpaid invoices; an admin or manager can't.
    const bookkeeper = await member("bookkeeper");
    const bq = (await bookkeeper("POST", "/qb-imports", { asOf: start })).json().id;
    expect((await bookkeeper("POST", `/qb-imports/${bq}/vendors`, { vendors: [{ name: "Fake Towel Co" }] })).statusCode).toBe(200);
    expect((await bookkeeper("POST", `/qb-imports/${bq}/invoices`, { invoices: [{ clientId: jamie, number: "9", dueDate: start, cents: 100 }] })).statusCode).toBe(403);
    expect((await (await member("admin"))("POST", "/qb-imports", { asOf: start })).statusCode).toBe(403);
    expect((await (await member("manager"))("GET", "/qb-imports")).statusCode).toBe(200);
    expect((await req("POST", "/qb-imports", { asOf: "2999-01-01" })).statusCode).toBe(400);

    // Audits carry ids and counts, never names.
    const audit = JSON.stringify((await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'qb_import.%'", [businessId])).rows);
    expect(audit).toContain("qb_import.undo");
    expect(audit).not.toMatch(/Linen|Jamie|Massage Tables|INV-88/);
  });
});
