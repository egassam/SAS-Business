import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeTotals, postSale } from "@sas/core";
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

  it("records sales and refunds in the books, matching Profit and loss; an undone refund is reversed", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Sales Books Massage", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    await db.query("UPDATE businesses SET tax_rate_bps = 800 WHERE id = $1", [businessId]);
    const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const tb = async () => (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json() as { debitCents: number; creditCents: number; rows: Array<{ name: string; type: string; debitCents: number; creditCents: number }> };
    const bal = (t: Awaited<ReturnType<typeof tb>>, name: string) => {
      const r = t.rows.find((x) => x.name === name);
      return r ? r.creditCents - r.debitCents : 0;
    };
    const ledgerIncome = (t: Awaited<ReturnType<typeof tb>>) => t.rows.filter((r) => r.type === "income").reduce((a, r) => a + r.creditCents - r.debitCents, 0);
    const plIncome = async () => ((await req("GET", `/reports/profit-loss?from=${day}&to=${day}`)).json().summary as Array<{ label: string; cents: number }>).find((x) => x.label === "Income")!.cents;

    const lines = [
      { kind: "service" as const, name: "Fake deep tissue", unitCents: 10000, quantity: 1, taxable: false, discountCents: 1000 },
      { kind: "product" as const, name: "Fake oil", unitCents: 2000, quantity: 2, taxable: true },
    ];
    const { totalCents } = computeTotals({ lines, orderDiscountCents: 500, tipCents: 1500, taxRateBps: 800 });
    const sale = await req("POST", "/sales", { lines, orderDiscountCents: 500, tipCents: 1500, payments: [{ method: "cash", amountCents: 5000 }, { method: "card_external", amountCents: totalCents - 5000 }] });
    expect(sale.statusCode, sale.body).toBe(201);
    const saleId = sale.json().id as string;
    let t = await tb();
    expect(t.debitCents).toBe(t.creditCents);
    expect(bal(t, "Service sales")).toBe(10000);
    expect(bal(t, "Product sales")).toBe(4000);
    expect(bal(t, "Discounts")).toBe(-1500);
    expect(bal(t, "Tips owed to staff")).toBe(1500);
    expect(bal(t, "Cash drawer")).toBe(-5000);
    expect(ledgerIncome(t)).toBe(await plIncome());
    const taxBefore = bal(t, "Sales tax to pay");
    expect(taxBefore).toBeGreaterThan(0);

    // Saving the books again for the same sale changes nothing.
    const { syncSale } = await import("../src/ledger.js");
    await syncSale(db, crypto, businessId, saleId);
    expect(Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1", [businessId])).rows[0].count)).toBe(1);

    // A part refund: its own entry, split like the reports split it.
    expect((await req("POST", `/sales/${saleId}/refund`, { method: "cash", amountCents: 3000, reason: "Fake short session" })).statusCode).toBe(201);
    t = await tb();
    expect(t.debitCents).toBe(t.creditCents);
    expect(bal(t, "Cash drawer")).toBe(-2000);
    expect(bal(t, "Refunds")).toBeLessThan(0);
    expect(bal(t, "Sales tax to pay")).toBeLessThan(taxBefore);
    expect(ledgerIncome(t)).toBe(await plIncome());

    // Undoing the refund reverses its entry.
    const refundId = (await req("GET", `/sales/${saleId}`)).json().refunds[0].id as string;
    expect((await req("POST", `/sales/${saleId}/refunds/${refundId}/undo`)).statusCode).toBe(200);
    t = await tb();
    expect(bal(t, "Refunds")).toBe(0);
    expect(bal(t, "Cash drawer")).toBe(-5000);
    expect(ledgerIncome(t)).toBe(await plIncome());
    const sources = (await db.query("SELECT source FROM journal_entries WHERE business_id = $1 ORDER BY created_at, source", [businessId])).rows.map((r) => r.source);
    expect(sources.sort()).toEqual(["reversal", "sale", "sale_refund"]);
  });

  it("keeps packages and gift certificates in the books, matching Profit and loss on cash and on accrual", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Prepaid Books Spa", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    const ok = async (method: "POST" | "PUT", url: string, payload: object) => {
      const r = await req(method, url, payload);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const yesterday = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago' - interval '1 day', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const clientId = (await ok("POST", "/clients", { name: "Fake Client Rivera" })).id as string;
    const threePack = (await ok("POST", "/package-types", { name: "Fake 3-pack", sessions: 3, priceCents: 10000 })).id as string;
    const giftLine = (cents: number, name: string) => ({ kind: "gift", name: "Gift certificate", unitCents: cents, quantity: 1, taxable: false, gift: { recipientName: name, fromName: "Fake Sender", design: "classic", deliver: "print" } });
    const service = (cents: number) => ({ kind: "service", name: "Fake massage", unitCents: cents, quantity: 1, taxable: false });

    // Three gift certificates sold together, and a package.
    const sold = await ok("POST", "/sales", { clientId, lines: [giftLine(10000, "Fake A"), giftLine(5000, "Fake B"), giftLine(2500, "Fake C")], payments: [{ method: "cash", amountCents: 17500 }] });
    await ok("POST", "/sales", { clientId, lines: [{ kind: "package", name: "Fake 3-pack", unitCents: 10000, quantity: 1, taxable: false, packageTypeId: threePack }], payments: [{ method: "venmo", amountCents: 10000 }] });
    const gifts = (await db.query("SELECT id, initial_cents, code_enc FROM gift_certificates WHERE sale_id = $1 ORDER BY initial_cents DESC", [sold.id])).rows;
    const [a, b, c] = gifts.map((g) => ({ id: g.id as string, code: crypto.decrypt(g.code_enc) }));
    // Gift A pays $40 of a visit; gift B is voided with $20 handed back; gift C expired yesterday unused.
    await ok("POST", "/sales", { clientId, lines: [service(4000)], payments: [{ method: "gift", amountCents: 4000, giftCode: a!.code }] });
    await ok("POST", `/gift-certificates/${b!.id}/void`, { method: "cash", amountCents: 2000 });
    await db.query("UPDATE gift_certificates SET expires_on = $2 WHERE id = $1", [c!.id, yesterday]);
    const { syncExpiredGifts } = await import("../src/ledger.js");
    expect(await syncExpiredGifts(db, crypto)).toBeGreaterThanOrEqual(1);
    // Part of the first sale refunded ($30).
    await ok("POST", `/sales/${sold.id}/refund`, { method: "cash", amountCents: 3000 });
    // The package: one session used, then $30 of what's left refunded and the rest kept.
    const pkg = (await req("GET", `/clients/${clientId}/packages`)).json().packages[0];
    await ok("POST", "/sales", { clientId, lines: [service(3333)], payments: [{ method: "package", amountCents: 3333, clientPackageId: pkg.id }] });
    await ok("POST", `/client-packages/${pkg.id}/refund`, { method: "cash", amountCents: 3000 });
    // A package brought over from before, then its value corrected.
    const opening = (await ok("POST", `/clients/${clientId}/packages`, { name: "Fake old 5-pack", sessionsLeft: 5, valueLeftCents: 25000 })).id as string;
    await ok("PUT", `/client-packages/${opening}`, { name: "Fake old 5-pack", sessionsLeft: 4, valueLeftCents: 20000, serviceIds: [] });

    for (const basis of ["cash", "accrual"] as const) {
      await ok("PUT", "/accounting-basis", { basis });
      const t = (await req("GET", `/ledger/trial-balance?through=${day}&basis=${basis}`)).json() as { debitCents: number; creditCents: number; rows: Array<{ name: string; type: string; debitCents: number; creditCents: number }> };
      expect(t.debitCents, basis).toBe(t.creditCents);
      const income = t.rows.filter((r) => r.type === "income").reduce((x, r) => x + r.creditCents - r.debitCents, 0);
      const pl = ((await req("GET", `/reports/profit-loss?from=${yesterday}&to=${day}`)).json().summary as Array<{ label: string; cents: number }>).find((x) => x.label === "Income")!.cents;
      expect(income, basis).toBe(pl);
      const owed = (name: string) => {
        const r = t.rows.find((x) => x.name === name);
        return r ? r.creditCents - r.debitCents : 0;
      };
      // The old package is owed at its corrected value; the sold package is closed.
      expect(owed("Packages owed to clients"), basis).toBe(20000);
      if (basis === "accrual") expect(owed("Gift certificates owed"), basis).toBeGreaterThan(0);
      else expect(owed("Gift certificates owed"), basis).toBe(0);
    }
    // Looking again changes nothing.
    const count = async () => Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1", [businessId])).rows[0].count);
    const before = await count();
    const { syncGift, syncPackage, syncSale } = await import("../src/ledger.js");
    for (const g of [a, b, c]) await syncGift(db, crypto, businessId, g!.id);
    await syncPackage(db, crypto, businessId, pkg.id);
    await syncPackage(db, crypto, businessId, opening);
    await syncSale(db, crypto, businessId, sold.id);
    expect(await count()).toBe(before);
  });

  it("keeps account credit in the books: paid ahead, used, paid back, brought over, corrected and rewards", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Credit Books Spa", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    const ok = async (method: "POST" | "PUT", url: string, payload: object) => {
      const r = await req(method, url, payload);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const clientId = (await ok("POST", "/clients", { name: "Fake Client Brooks" })).id as string;
    const other = (await ok("POST", "/clients", { name: "Fake Client Dale" })).id as string;
    await ok("PUT", "/reward-settings", { loyaltyVisits: 2, loyaltyCreditCents: 500, referralCreditCents: null });
    await ok("POST", `/clients/${clientId}/credit`, { kind: "received", amountCents: 10000, method: "cash" });
    await ok("POST", "/sales", { clientId, lines: [{ kind: "service", name: "Fake massage", unitCents: 6000, quantity: 1, taxable: false }], payments: [{ method: "credit", amountCents: 6000 }] });
    await ok("POST", "/sales", { clientId, lines: [{ kind: "service", name: "Fake massage", unitCents: 3000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 3000 }] });
    await ok("POST", `/clients/${clientId}/credit`, { kind: "paid_back", amountCents: 2000, method: "venmo" });
    await ok("POST", `/clients/${clientId}/credit`, { kind: "adjusted", amountCents: -1000, note: "Fake correction" });
    await ok("POST", "/credits/import", { asOf: day, entries: [{ clientId: other, amountCents: 5000 }] });

    const t = (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json() as { debitCents: number; creditCents: number; rows: Array<{ name: string; type: string; debitCents: number; creditCents: number }> };
    expect(t.debitCents).toBe(t.creditCents);
    const bal = (name: string) => {
      const r = t.rows.find((x) => x.name === name);
      return r ? r.creditCents - r.debitCents : 0;
    };
    const onAccount = Number((await db.query("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM client_credit_entries WHERE business_id = $1", [businessId])).rows[0].c);
    // 100 in - 60 used - 20 back - 10 corrected + 5 reward (second visit) + 50 brought over.
    expect(onAccount).toBe(6500);
    expect(bal("Account credit and deposits owed")).toBe(onAccount);
    expect(bal("Cash drawer")).toBe(-13000);
    expect(bal("Checking")).toBe(2000);
    expect(bal("Discounts")).toBe(-500);
    const income = t.rows.filter((r) => r.type === "income").reduce((x, r) => x + r.creditCents - r.debitCents, 0);
    const pl = ((await req("GET", `/reports/profit-loss?from=${day}&to=${day}`)).json().summary as Array<{ label: string; cents: number }>).find((x) => x.label === "Income")!.cents;
    expect(income).toBe(pl);
  });

  it("keeps invoices, their payments, repeating expenses and software subscriptions in the books, matching Profit and loss", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Invoice Books Spa", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    const ok = async (method: "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
      const r = await req(method, url, payload);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const monthStart = `${day.slice(0, 8)}01`;
    const org = (await ok("POST", "/clients", { name: "Fake Lakeside Center" })).id as string;
    const inv = (lines: Array<{ unitCents: number }>) => ({ clientId: org, invoiceDate: day, termsDays: 15, billTo: "", note: "", lines: lines.map((l, i) => ({ description: `Fake line ${i}`, quantityHundredths: 100, unitCents: l.unitCents, taxable: false })) });
    // Invoice 1: sent, $500; $200 paid by check, a $100 payment entered by mistake and removed.
    const one = (await ok("POST", "/invoices", inv([{ unitCents: 30000 }, { unitCents: 20000 }]))).id as string;
    await ok("POST", `/invoices/${one}/send`, { how: "mark" });
    await ok("POST", `/invoices/${one}/payments`, { paidDate: day, amountCents: 20000, method: "check" });
    const wrong = (await ok("POST", `/invoices/${one}/payments`, { paidDate: day, amountCents: 10000, method: "cash" })).id as string;
    await ok("DELETE", `/invoices/${one}/payments/${wrong}`);
    // Invoice 2: sent for $80, edited to $90 (no payments yet), then voided. Invoice 3: a draft (nothing in the books).
    const two = (await ok("POST", "/invoices", inv([{ unitCents: 8000 }]))).id as string;
    await ok("POST", `/invoices/${two}/send`, { how: "mark" });
    await ok("PUT", `/invoices/${two}`, inv([{ unitCents: 9000 }]));
    await ok("POST", `/invoices/${two}/void`);
    await ok("POST", "/invoices", inv([{ unitCents: 5000 }]));
    // A balance brought over from QuickBooks: owed, not income.
    await ok("POST", "/balances/import-owed", { asOf: day, entries: [{ clientId: org, amountCents: 4500 }] });
    // A repeating expense due today.
    await ok("POST", "/expense-repeats", { frequency: "monthly", category: "rent", amountCents: 70000, method: "bank", vendor: "Fake Properties", note: "", startDate: day });
    await req("GET", `/expenses?from=${monthStart}&to=${day}`);
    // Software subscriptions read from Stripe: a monthly plan paid today, a yearly plan paid today, a fee and a refund.
    await db.query(
      `INSERT INTO software_invoices (business_id, stripe_id, status, subtotal_cents, tax_cents, paid_cents, created_on, paid_on, period_start, period_end)
       VALUES ($1, 'in_fake_1', 'paid', 4900, 0, 4900, $2, $2, $2, ($2::date + interval '1 month')::date), ($1, 'in_fake_2', 'paid', 49000, 0, 49000, $2, $2, $2, ($2::date + interval '1 year')::date)`,
      [businessId, day],
    );
    await db.query("INSERT INTO software_balance (business_id, stripe_id, kind, on_date, cents, created_ts) VALUES ($1, 'txn_fake_1', 'fee', $2, 180, 1), ($1, 'txn_fake_2', 'refund', $2, 1000, 2)", [businessId, day]);
    const { syncSoftwareBooks } = await import("../src/ledger.js");
    await syncSoftwareBooks(db, businessId);

    for (const basis of ["cash", "accrual"] as const) {
      await ok("PUT", "/accounting-basis", { basis });
      const t = (await req("GET", `/ledger/trial-balance?through=${day}&basis=${basis}`)).json() as { debitCents: number; creditCents: number; rows: Array<{ name: string; type: string; debitCents: number; creditCents: number }> };
      expect(t.debitCents, basis).toBe(t.creditCents);
      const bal = (name: string) => {
        const r = t.rows.find((x) => x.name === name);
        return r ? r.debitCents - r.creditCents : 0;
      };
      // Owed: invoice 1's $300 still open plus the $45 brought over.
      expect(bal("Money clients owe"), basis).toBe(30000 + 4500);
      expect(bal("Rent or space"), basis).toBe(70000);
      const doc = (await req("GET", `/reports/profit-loss?from=${monthStart}&to=${day}`)).json().summary as Array<{ label: string; cents: number }>;
      const income = t.rows.filter((r) => r.type === "income").reduce((x, r) => x + r.creditCents - r.debitCents, 0);
      const expenses = t.rows.filter((r) => r.type === "expense").reduce((x, r) => x + r.debitCents - r.creditCents, 0);
      expect(income, basis).toBe(doc.find((x) => x.label === "Income")!.cents);
      expect(expenses, basis).toBe(doc.find((x) => x.label === "Expenses")!.cents);
    }
  });

  it("fills in the books from past records once, checks them against the reports, and serves the Books screens", async () => {
    const { cookie } = await signUp(app);
    const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Backfill Books Spa", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
    const req = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
    const ok = async (method: "POST" | "PATCH", url: string, payload: object) => {
      const r = await req(method, url, payload);
      expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
      return r.json();
    };
    const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
    const yearStart = `${day.slice(0, 4)}-01-01`;
    const service = (cents: number) => ({ kind: "service", name: "Fake massage", unitCents: cents, quantity: 1, taxable: false });
    const saleId = (await ok("POST", "/sales", { lines: [service(9000)], tipCents: 1000, payments: [{ method: "cash", amountCents: 10000 }] })).id as string;
    await ok("POST", `/sales/${saleId}/refund`, { method: "cash", amountCents: 2000, reason: "Fake" });
    await ok("POST", "/expenses", { date: day, category: "supplies", amountCents: 2500, method: "cash" });

    // As if these were made before the books existed: no entries yet.
    const count = async () => Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1", [businessId])).rows[0].count);
    const before = await count();
    expect(before).toBeGreaterThan(0);
    await db.query("DELETE FROM journal_entries WHERE business_id = $1", [businessId]);
    expect((await req("GET", "/ledger/accounts")).json().status.filledIn).toBe(false);
    const { backfillDueBusinesses, syncBusinessBooks } = await import("../src/ledger.js");
    const { checkDueBooks } = await import("../src/routes/accounting.js");
    // Other test businesses may be waiting too: run until this one is done.
    for (let i = 0; i < 100 && !(await req("GET", "/ledger/accounts")).json().status.filledIn; i++) await backfillDueBusinesses(db, crypto, 20);
    expect(await count()).toBe(before);
    // Running it again changes nothing.
    expect(await syncBusinessBooks(db, crypto, businessId)).toBe(0);
    expect(await count()).toBe(before);

    // The check: the books equal Profit and loss.
    const check = (await req("GET", `/ledger/check?from=${yearStart}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check.rows)).toBe(true);
    expect(check.rows.find((r: { label: string }) => r.label === "Tips").books).toBe(800); // the refund takes its share of the tip
    for (let i = 0; i < 100 && !(await req("GET", "/ledger/accounts")).json().status.checkedOn; i++) await checkDueBooks(db, crypto, 20);
    const status = (await req("GET", "/ledger/accounts")).json().status;
    expect(status.checkedOn).toBe(day);
    expect(status.checkOk).toBe(true);

    // Chart of accounts: add, rename, renumber, hide; the app's own accounts can only be renamed.
    const chart = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string | null; code: string; name: string; type: string }>;
    const acct = (key: string) => chart.find((a) => a.key === key)!;
    expect((await req("POST", "/ledger/accounts", { code: "4000", name: "Fake clash", type: "income" })).statusCode).toBe(409);
    const savings = (await ok("POST", "/ledger/accounts", { code: "1020", name: "Fake savings", type: "asset" })).id as string;
    await ok("PATCH", `/ledger/accounts/${savings}`, { code: "1025", name: "Fake savings account" });
    await ok("PATCH", `/ledger/accounts/${acct("sales_services").id}`, { name: "Massage sales" });
    expect((await req("PATCH", `/ledger/accounts/${acct("sales_services").id}`, { code: "4005" })).statusCode).toBe(409);
    expect((await req("PATCH", `/ledger/accounts/${acct("cash").id}`, { hidden: true })).statusCode).toBe(409);
    const loan = (await ok("POST", "/ledger/accounts", { code: "2710", name: "Fake equipment loan", type: "liability" })).id as string;

    // Opening balances: $1,500 in savings, $400 owed on the loan; the rest goes to Opening balance equity.
    const opening = (await ok("POST", "/ledger/opening", { date: yearStart, lines: [{ accountId: savings, cents: 150000 }, { accountId: loan, cents: 40000 }] })).id as string;
    const tb = (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json();
    expect(tb.debitCents).toBe(tb.creditCents);
    expect(tb.rows.find((r: { code: string }) => r.code === "3950").creditCents).toBe(110000);
    expect(tb.rows.find((r: { code: string }) => r.code === "2710").creditCents).toBe(40000);

    // A manual entry: move $200 from savings to the cash drawer, with a memo.
    const moved = (await ok("POST", "/ledger/entries", { date: day, memo: "Fake float for the drawer", lines: [{ accountId: acct("cash").id, debitCents: 20000, creditCents: 0 }, { accountId: savings, debitCents: 0, creditCents: 20000 }] })).id as string;

    // Journal: entries newest first, typed ones marked, memo shown to the person allowed to see it.
    const journal = (await req("GET", `/ledger/entries?from=${yearStart}&to=${day}&basis=cash`)).json();
    expect(journal.rows.length).toBe(before + 2);
    const m = journal.rows.find((r: { id: string }) => r.id === moved);
    expect(m.manual).toBe(true);
    expect(m.memo).toBe("Fake float for the drawer");
    expect(journal.rows.find((r: { source: string }) => r.source === "sale").manual).toBe(false);
    expect(journal.rows.find((r: { source: string }) => r.source === "sale").lines.some((l: { name: string }) => l.name === "Massage sales")).toBe(true);

    // General ledger for savings: running balance.
    const gl = (await req("GET", `/ledger/entries?from=${yearStart}&to=${day}&basis=cash&accountId=${savings}`)).json();
    expect(gl.openingCents).toBe(0);
    expect(gl.rows.map((r: { balanceCents: number }) => r.balanceCents)).toEqual([150000, 130000]);
    // From today on, the opening balance carries in (unless the books started today).
    if (day !== yearStart) {
      const g2 = (await req("GET", `/ledger/entries?from=${day}&to=${day}&basis=cash&accountId=${savings}`)).json();
      expect(g2.openingCents).toBe(150000);
      expect(g2.rows.length).toBe(1);
    }

    // Reversing: typed entries only, once.
    const saleEntry = journal.rows.find((r: { source: string }) => r.source === "sale").id as string;
    expect((await req("POST", `/ledger/entries/${saleEntry}/reverse`, {})).statusCode).toBe(409);
    await ok("POST", `/ledger/entries/${moved}/reverse`, {});
    expect((await req("POST", `/ledger/entries/${moved}/reverse`, {})).statusCode).toBe(404);
    await ok("POST", `/ledger/entries/${opening}/reverse`, {});
    const after = (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json();
    expect(after.rows.find((r: { code: string }) => r.code === "1025")).toBeUndefined();
    expect((await req("GET", `/ledger/check?from=${yearStart}&to=${day}`)).json().ok).toBe(true);

    // Audit: ids and counts only, never the memo.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'ledger.%'", [businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["ledger.journal_view", "ledger.ledger_view", "ledger.entry_reverse", "ledger.opening_create", "ledger.account_create", "ledger.account_update"]));
    expect(JSON.stringify(audit)).not.toContain("Fake float");
  });
});
