import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postSale } from "@sas/core";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { saveEntry } from "../src/ledger.js";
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

// Fake data only.
describe("ledger storage", () => {
  it("sets up the chart, saves balanced entries once, refuses closed dates, and gives a trial balance", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Ledger Test Massage", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });

    const chart = (await req("GET", "/ledger/accounts")).json();
    expect(chart.settings.entityType).toBe("sole_owner");
    const acct = (key: string) => (chart.accounts as Array<{ id: string; key: string; code: string }>).find((a) => a.key === key)!;
    expect(acct("sales_services").code).toBe("4000");
    // Asking again adds nothing.
    expect((await req("GET", "/ledger/accounts")).json().accounts.length).toBe(chart.accounts.length);

    // Partnership: the equity accounts change while the books are empty.
    expect((await req("PUT", "/ledger/settings", { entityType: "partnership", booksStart: "2027-01-01", closedThrough: null })).statusCode).toBe(200);
    const p = (await req("GET", "/ledger/accounts")).json();
    expect(p.accounts.some((a: { key: string }) => a.key === "capital_1")).toBe(true);
    expect(p.accounts.some((a: { key: string }) => a.key === "owner_draws")).toBe(false);
    const pa = (key: string) => (p.accounts as Array<{ id: string; key: string }>).find((a) => a.key === key)!.id;

    // A manual entry: partner 1 puts $1,000 in the bank. Unbalanced and one-sided lines are refused.
    const bad = await req("POST", "/ledger/entries", { date: "2027-01-02", lines: [{ accountId: pa("checking"), debitCents: 100000, creditCents: 0 }, { accountId: pa("capital_0"), debitCents: 0, creditCents: 90000 }] });
    expect(bad.statusCode).toBe(400);
    const both = await req("POST", "/ledger/entries", { date: "2027-01-02", lines: [{ accountId: pa("checking"), debitCents: 5, creditCents: 5 }, { accountId: pa("capital_0"), debitCents: 0, creditCents: 0 }] });
    expect(both.statusCode).toBe(400);
    const ok = await req("POST", "/ledger/entries", { date: "2027-01-02", memo: "Partner money in", lines: [{ accountId: pa("checking"), debitCents: 100000, creditCents: 0 }, { accountId: pa("capital_0"), debitCents: 0, creditCents: 100000 }] });
    expect(ok.statusCode, ok.body).toBe(200);
    const memo = (await db.query("SELECT memo_enc FROM journal_entries WHERE id = $1", [ok.json().id])).rows[0].memo_enc as string;
    expect(memo).not.toContain("Partner money");

    // An automatic entry is saved once per source and basis.
    const sale = postSale({ date: "2027-01-03", lines: [{ kind: "service", cents: 9000 }], tipCents: 1000, payments: [{ method: "card", cents: 10000 }] });
    expect(await saveEntry(db, crypto, businessId, sale, { source: "sale", sourceId: "sale-1" })).not.toBeNull();
    expect(await saveEntry(db, crypto, businessId, sale, { source: "sale", sourceId: "sale-1" })).toBeNull();

    // Business type can't change once there are entries.
    expect((await req("PUT", "/ledger/settings", { entityType: "s_corp", booksStart: "2027-01-01", closedThrough: null })).statusCode).toBe(409);

    // Trial balance: debits equal credits.
    const tb = (await req("GET", "/ledger/trial-balance?through=2027-01-31&basis=cash")).json();
    expect(tb.debitCents).toBe(tb.creditCents);
    expect(tb.debitCents).toBe(100000 + 10000);
    expect(tb.rows.find((r: { code: string }) => r.code === "4000").creditCents).toBe(9000);
    expect((await req("GET", "/ledger/trial-balance?through=2027-01-02&basis=cash")).json().debitCents).toBe(100000);

    // Close the books through January 2: an entry on that date is refused.
    expect((await req("PUT", "/ledger/settings", { entityType: "partnership", booksStart: "2027-01-01", closedThrough: "2027-01-02" })).statusCode).toBe(200);
    const late = await req("POST", "/ledger/entries", { date: "2027-01-02", lines: [{ accountId: pa("checking"), debitCents: 100, creditCents: 0 }, { accountId: pa("capital_0"), debitCents: 0, creditCents: 100 }] });
    expect(late.statusCode).toBe(409);

    // Audit: ids and counts only.
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'ledger.%'", [businessId])).rows.map((r) => JSON.stringify(r.metadata));
    expect(audit.length).toBeGreaterThanOrEqual(3);
    expect(audit.join(" ")).not.toContain("Partner money");
  });

  it("records expenses in the books, and an edit or removal reverses the old entry", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Expense Books Massage", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    const tb = async () => (await req("GET", "/ledger/trial-balance?through=2027-12-31&basis=cash")).json() as { debitCents: number; creditCents: number; rows: Array<{ code: string; name: string; debitCents: number; creditCents: number }> };
    const row = (t: Awaited<ReturnType<typeof tb>>, name: string) => t.rows.find((r) => r.name === name);

    const created = await req("POST", "/expenses", { date: "2027-01-05", category: "rent", amountCents: 50000, method: "bank", vendor: "Fake Landlord LLC" });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;
    let t = await tb();
    expect(row(t, "Rent or space")?.debitCents).toBe(50000);
    expect(row(t, "Checking")?.creditCents).toBe(50000);

    // Edit: now $450 on the business credit card. The old entry is reversed, a new one posted.
    expect((await req("PUT", `/expenses/${id}`, { date: "2027-01-05", category: "rent", amountCents: 45000, method: "card" })).statusCode).toBe(200);
    t = await tb();
    expect(row(t, "Rent or space")?.debitCents).toBe(45000);
    expect(row(t, "Checking")).toBeUndefined();
    expect(row(t, "Business credit card")?.creditCents).toBe(45000);
    const entries = (await db.query("SELECT source, reversed_by FROM journal_entries WHERE business_id = $1 ORDER BY created_at", [businessId])).rows;
    expect(entries.map((e) => e.source)).toEqual(["expense", "reversal", "expense"]);
    expect(entries[0].reversed_by).not.toBeNull();

    // Saving the same thing again changes nothing.
    expect((await req("PUT", `/expenses/${id}`, { date: "2027-01-05", category: "rent", amountCents: 45000, method: "card" })).statusCode).toBe(200);
    expect(Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1", [businessId])).rows[0].count)).toBe(3);

    // Removed: the books go back to nothing for it.
    expect((await req("DELETE", `/expenses/${id}`)).statusCode).toBe(200);
    t = await tb();
    expect(t.debitCents).toBe(0);
    expect(t.creditCents).toBe(0);

    // Closed books: an expense dated in the closed period is refused, and nothing is saved.
    expect((await req("PUT", "/ledger/settings", { entityType: "sole_owner", booksStart: null, closedThrough: "2027-01-31" })).statusCode).toBe(200);
    const late = await req("POST", "/expenses", { date: "2027-01-20", category: "supplies", amountCents: 1000, method: "cash" });
    expect(late.statusCode).toBe(409);
    expect(Number((await db.query("SELECT count(*) FROM expenses WHERE business_id = $1 AND deleted_at IS NULL", [businessId])).rows[0].count)).toBe(0);
    expect((await req("POST", "/expenses", { date: "2027-02-01", category: "supplies", amountCents: 1000, method: "cash" })).statusCode).toBe(201);
    expect(row(await tb(), "Cash drawer")?.creditCents).toBe(1000);
  });
});
