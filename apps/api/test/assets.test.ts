import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDaysTo } from "@sas/core";
import { syncAllAssets } from "../src/assets.js";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake assets and loans, fake data only.
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

beforeAll(async () => {
  const s = await setupApp();
  ({ app, db } = s);
  crypto = (s as unknown as { crypto: FieldCrypto }).crypto;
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
  const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
  const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
  return { businessId, req, ok, member, day, acct };
}

const pl = async (req: Awaited<ReturnType<typeof business>>["req"], from: string, to: string) => (await req("GET", `/reports/profit-loss?from=${from}&to=${to}`)).json();
const cents = (doc: { tables: Array<{ caption: string; rows: Array<{ cells: Array<string | number> }> }> }, table: string, row: string) =>
  doc.tables.find((t) => t.caption === table)?.rows.find((r) => r.cells[0] === row)?.cells[1];

describe("fixed assets and loans", () => {
  it("buys an asset, posts monthly depreciation, sells it with a gain, and keeps the books equal to P&L", async () => {
    const { businessId, req, ok, member, day, acct } = await business("Assets Fake Massage");
    const start = `${addDaysTo(day, -100).slice(0, 7)}-15`;
    // A $1,200 massage table, straight-line over 60 months, paid from checking ~3 months ago.
    const a = await ok("POST", "/assets", { name: "Fake massage table", category: "equipment", inServiceDate: start, costCents: 120000, method: "straight_line", lifeMonths: 60, paidAccountId: acct("checking") });
    expect((await req("POST", "/assets", { name: "Bad", category: "equipment", inServiceDate: start, costCents: 1000, salvageCents: 1000, method: "straight_line", lifeMonths: 12, paidAccountId: null })).statusCode).toBe(400);
    expect((await db.query("SELECT name_enc FROM fixed_assets WHERE id = $1", [a.id])).rows[0].name_enc).not.toContain("table");
    const list = (await req("GET", "/assets")).json();
    const months = Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'asset' AND source_id LIKE '%:dep:%'", [businessId])).rows[0].count);
    expect(months).toBeGreaterThanOrEqual(2);
    expect(list.assets[0]).toMatchObject({ name: "Fake massage table", costCents: 120000, accumulatedCents: months * 2000, bookCents: 120000 - months * 2000, paidAccount: "1000 Checking" });
    // Running the job again posts nothing new.
    await syncAllAssets(db, crypto);
    expect(Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'asset' AND reversed_by IS NULL", [businessId])).rows[0].count)).toBe(months + 1);

    const doc = await pl(req, start, day);
    expect(cents(doc, "Expenses", "Depreciation")).toBe(months * 2000);
    let check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);

    // Sold today for $1,500: a gain over what's left in the books.
    const sold = await ok("POST", `/assets/${a.id}/dispose`, { date: day, proceedsCents: 150000, accountId: acct("checking") });
    const kept = Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'asset' AND source_id LIKE '%:dep:%' AND reversed_by IS NULL", [businessId])).rows[0].count);
    expect(sold.gainCents).toBe(150000 - (120000 - kept * 2000));
    const after = await pl(req, start, day);
    expect(cents(after, "Income", "Gain on selling assets")).toBe(sold.gainCents);
    check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    const bs = (await req("GET", `/ledger/balance-sheet?date=${day}`)).json();
    expect(JSON.stringify(bs)).not.toContain("Fake massage");
    // Undo the sale, then remove it all: nothing is left in the books.
    await ok("POST", `/assets/${a.id}/undispose`);
    await ok("DELETE", `/assets/${a.id}`);
    expect(Number((await db.query(`SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts x ON x.id = l.account_id
      WHERE e.business_id = $1 AND x.key = 'equipment'`, [businessId])).rows[0].n)).toBe(0);

    // Section 179 on a computer: the whole cost in its first month.
    await ok("POST", "/assets", { name: "Fake laptop", category: "computers", inServiceDate: start, costCents: 90000, method: "section_179", paidAccountId: acct("credit_card") });
    expect(cents(await pl(req, start, day), "Expenses", "Depreciation")).toBe(90000);
    // Already in the opening balances: no purchase entry.
    await ok("POST", "/assets", { name: "Fake old chair", category: "furniture", inServiceDate: "2020-01-10", costCents: 50000, method: "macrs", macrsClass: "7", paidAccountId: null });
    expect(Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'asset' AND source_id LIKE '%:buy'", [businessId])).rows[0].count)).toBe(2);
    // A manager can look, not change.
    const manager = await member("manager");
    expect((await manager("GET", "/assets")).statusCode).toBe(200);
    expect((await manager("POST", "/assets", { name: "x", category: "equipment", inServiceDate: day, costCents: 100, method: "section_179", paidAccountId: null })).statusCode).toBe(403);
    const meta = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1", [businessId])).rows);
    expect(meta).not.toMatch(/massage table|laptop|chair/i);
  });

  it("takes a loan, splits payments into interest and principal, and a bank line can pay it", async () => {
    const { businessId, req, ok, day, acct } = await business("Loans Fake Massage");
    const start = addDaysTo(day, -40);
    const loan = await ok("POST", "/loans", { name: "Fake Bank truck loan", startDate: start, principalCents: 2000000, rateBps: 600, termMonths: 36, firstPaymentDate: addDaysTo(start, 30), receivedAccountId: acct("checking") });
    expect((await req("POST", "/loans", { name: "x", startDate: start, principalCents: 100000, rateBps: 1200, termMonths: 12, firstPaymentDate: start, paymentCents: 500, receivedAccountId: null })).statusCode).toBe(400);
    let l = (await req("GET", "/loans")).json();
    expect(l.loans[0]).toMatchObject({ name: "Fake Bank truck loan", paymentCents: 60844, balanceCents: 2000000, receivedAccount: "1000 Checking" });
    expect(l.loans[0].schedule).toHaveLength(36);
    expect(l.loans[0].next).toEqual({ date: addDaysTo(start, 30), cents: 60844 });

    const p1 = await ok("POST", `/loans/${loan.id}/payments`, { date: addDaysTo(start, 30), amountCents: 60844, accountId: acct("checking") });
    expect(p1).toMatchObject({ interestCents: 10000, principalCents: 50844 });
    expect((await req("POST", `/loans/${loan.id}/payments`, { date: day, amountCents: 100, accountId: acct("loans") })).statusCode).toBe(400);
    expect((await req("POST", `/loans/${loan.id}/payments`, { date: day, amountCents: 3000000, accountId: acct("checking") })).statusCode).toBe(400);
    // An extra payment goes all to principal.
    await ok("POST", `/loans/${loan.id}/payments`, { date: day, amountCents: 49156, accountId: acct("checking"), extra: true });
    l = (await req("GET", "/loans")).json();
    expect(l.loans[0].balanceCents).toBe(1900000);
    expect(cents(await pl(req, start, day), "Expenses", "Loan interest")).toBe(10000);
    let check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    const tb = (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json();
    expect((tb.rows as Array<{ name: string; creditCents: number }>).find((r) => r.name === "Loans")?.creditCents).toBe(1900000);
    expect((await req("DELETE", `/loans/${loan.id}`)).statusCode).toBe(409);

    // A bank line sorted as a loan payment: split the same way; undo takes it away.
    const checking = acct("checking");
    await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: day, amountCents: -50000, description: "FAKE BANK LOAN PMT", ref: null }] });
    const line = (await req("GET", `/bank/lines?accountId=${checking}`)).json().lines.find((x: { description: string }) => x.description === "FAKE BANK LOAN PMT");
    expect((await req("POST", `/bank/lines/${line.id}/sort`, { action: { kind: "loan", loanId: loan.id }, rule: { text: "fake bank loan", direction: "out" } })).statusCode).toBe(400);
    await ok("POST", `/bank/lines/${line.id}/sort`, { action: { kind: "loan", loanId: loan.id } });
    l = (await req("GET", "/loans")).json();
    expect(l.loans[0].payments).toHaveLength(3);
    expect(l.loans[0].payments.at(-1)).toMatchObject({ interestCents: 9500, principalCents: 40500, onBankLine: true });
    expect((await req("DELETE", `/loans/${loan.id}/payments/${l.loans[0].payments.at(-1).id}`)).statusCode).toBe(409);
    check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    await ok("POST", `/bank/lines/${line.id}/undo`);
    expect((await req("GET", "/loans")).json().loans[0].payments).toHaveLength(2);
    // Removing the first payment splits the extra one again (still all principal).
    await ok("DELETE", `/loans/${loan.id}/payments/${p1.id}`);
    expect((await req("GET", "/loans")).json().loans[0].balanceCents).toBe(2000000 - 49156);
    const meta = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1", [businessId])).rows);
    expect(meta).not.toMatch(/truck/i);
  });
});
