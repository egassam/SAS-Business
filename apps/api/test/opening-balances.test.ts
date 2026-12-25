import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** A made-up business whose books start 10 days ago, with $250 in checking and $60 in the drawer from before then. */
async function business(name: string) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const ok = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const r = await req(method, url, payload);
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const today = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
  const start = plus(today, -10);
  const accounts = (await ok("GET", "/ledger/accounts")).accounts as Array<{ id: string; key: string; code: string }>;
  const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
  /** An account's balance through a day: debits less credits, in cents. */
  const balance = async (key: string, through = today, basis = "cash") => {
    const r = (await ok("GET", `/ledger/trial-balance?through=${through}&basis=${basis}`)).rows.find((x: { id: string }) => x.id === acct(key));
    return r ? r.debitCents - r.creditCents : 0;
  };
  const move = (date: string, debit: string, credit: string, cents: number) =>
    ok("POST", "/ledger/entries", { date, lines: [{ accountId: acct(debit), debitCents: cents, creditCents: 0 }, { accountId: acct(credit), debitCents: 0, creditCents: cents }] });
  await move(plus(start, -5), "checking", "sales_other", 30000);
  await move(plus(start, -4), "cash", "sales_other", 6000);
  const early = (await ok("POST", "/expenses", { date: plus(start, -3), category: "supplies", amountCents: 5000, method: "bank" })).id as string;
  const open = (lines: Array<[string, number]>, date = start) => ({ date, lines: lines.map(([k, cents]) => ({ accountId: acct(k), cents })) });
  const line = (n: number, amountCents: number, description: string) => ({ date: plus(start, n), amountCents, description, ref: null });
  return { businessId, req, ok, today, start, acct, balance, move, early, open, line };
}

// Fake data only.
describe("opening balances", () => {
  it("replace what the app had before the books start, keep up with later changes, and are replaced when saved again", async () => {
    const b = await business("Opening Massage");
    expect(await b.balance("checking")).toBe(25000);
    const shown = await b.ok("GET", `/ledger/opening?date=${b.start}`);
    expect(shown.saved).toBeNull();
    expect(shown.before).toEqual(expect.arrayContaining([{ accountId: b.acct("checking"), cents: 25000, ask: true }, { accountId: b.acct("cash"), cents: 6000, ask: true }]));

    // $5,000 really in checking, nothing in the drawer, $400 owed on the card.
    await b.ok("POST", "/ledger/opening", b.open([["checking", 500000], ["cash", 0], ["credit_card", 40000]]));
    for (const basis of ["cash", "accrual"]) {
      expect(await b.balance("checking", b.today, basis)).toBe(500000);
      expect(await b.balance("cash", b.today, basis)).toBe(0);
      expect(await b.balance("credit_card", b.today, basis)).toBe(-40000);
    }
    // The days before, and what was earned and spent then, stay as they were.
    expect(await b.balance("checking", plus(b.start, -1))).toBe(25000);
    expect(await b.balance("sales_other")).toBe(-36000);
    expect((await b.ok("GET", "/ledger/accounts")).settings.booksStart).toBe(b.start);
    expect((await b.ok("GET", `/ledger/check?from=${plus(b.start, -9)}&to=${b.today}`)).ok).toBe(true);

    // Something from before is changed, added or removed later: the opening balance still holds.
    await b.ok("PUT", `/expenses/${b.early}`, { date: plus(b.start, -3), category: "supplies", amountCents: 7500, method: "bank" });
    expect(await b.balance("checking")).toBe(500000);
    await b.ok("DELETE", `/expenses/${b.early}`);
    await b.move(plus(b.start, -1), "checking", "sales_other", 1234);
    expect(await b.balance("checking")).toBe(500000);
    // From the start on, everything counts.
    await b.move(b.start, "checking", "sales_other", 1000);
    expect(await b.balance("checking")).toBe(501000);

    // Saving again replaces; an account left out goes back to what the app had.
    await b.ok("POST", "/ledger/opening", b.open([["checking", 480000], ["credit_card", 40000]]));
    expect(await b.balance("checking")).toBe(481000);
    expect(await b.balance("cash")).toBe(6000);
    await b.ok("POST", "/ledger/opening", b.open([["checking", 480000], ["credit_card", 40000]]));
    expect(await b.balance("checking")).toBe(481000);
    expect((await b.ok("GET", `/ledger/opening?date=${b.start}`)).saved).toEqual({ date: b.start, lines: [{ accountId: b.acct("checking"), cents: 480000 }, { accountId: b.acct("credit_card"), cents: 40000 }] });

    // The start date moves with the opening balances, not by itself; each account once; no income.
    expect((await b.req("PUT", "/ledger/settings", { entityType: "sole_owner", booksStart: plus(b.start, 1), closedThrough: null })).statusCode).toBe(409);
    expect((await b.req("POST", "/ledger/opening", b.open([["checking", 1], ["checking", 2]]))).statusCode).toBe(400);
    expect((await b.req("POST", "/ledger/opening", b.open([["sales_other", 1]]))).statusCode).toBe(400);

    // Undone in the journal: back to what the app had.
    const entry = (await b.ok("GET", `/ledger/entries?from=${b.start}&to=${b.start}&basis=cash`)).rows.find((r: { source: string; reversed: boolean }) => r.source === "opening" && !r.reversed).id as string;
    await b.ok("POST", `/ledger/entries/${entry}/reverse`, {});
    expect(await b.balance("checking")).toBe(30000 + 1234 + 1000);
    expect((await b.ok("GET", `/ledger/opening?date=${b.start}`)).saved).toBeNull();
  });

  it("agree with the bank: a check cashed after the start still counts, card machine deposits with fees, reconciled and locked", async () => {
    const b = await business("Opening Bank Massage");
    // A check for $75 written before the start; the bank hasn't seen it, so its $5,000 doesn't know about it.
    await b.ok("POST", "/expenses", { date: plus(b.start, -1), category: "supplies", amountCents: 7500, method: "bank" });
    await b.ok("POST", "/ledger/opening", b.open([["checking", 500000], ["cash", 6000], ["card_clearing", 15000]]));
    expect(await b.balance("checking")).toBe(500000);
    // $100 on the card machine after the start.
    await b.ok("POST", "/sales", { lines: [{ kind: "custom", name: "Fake massage", unitCents: 10000, quantity: 1, taxable: false }], payments: [{ method: "card_external", amountCents: 10000 }] });
    const r = await b.ok("POST", "/bank/import", { accountId: b.acct("checking"), lines: [b.line(-6, 30000, "OLD FAKE DEPOSIT"), b.line(1, -7500, "FAKE CHECK 101"), b.line(2, 15000, "FAKE CARD CO"), b.line(3, 9725, "FAKE CARD CO")] });
    expect(r).toMatchObject({ added: 3, before: 1, matched: 1 });
    expect(await b.balance("checking")).toBe(492500);

    const lines = (await b.ok("GET", `/bank/lines?accountId=${b.acct("checking")}&show=open`)).lines as Array<{ id: string; amountCents: number }>;
    const id = (cents: number) => lines.find((l) => l.amountCents === cents)!.id;
    const sort = (lineId: string, feeCents: number, rule: object | null = null) => b.req("POST", `/bank/lines/${lineId}/sort`, { action: { kind: "card_deposit", feeCents }, rule });
    expect((await sort(id(9725), 275, { text: "fake card co", direction: "in" })).statusCode).toBe(400);
    expect((await sort(id(9725), 275)).statusCode).toBe(200);
    expect((await sort(id(15000), 0)).statusCode).toBe(200);
    expect(await b.balance("card_clearing")).toBe(0);
    expect(await b.balance("payment_fees")).toBe(275);
    // Not income twice.
    expect(await b.balance("sales_other")).toBe(-46000);
    // Undo and back.
    await b.ok("POST", `/bank/lines/${id(15000)}/undo`, {});
    expect(await b.balance("card_clearing")).toBe(15000);
    expect((await sort(id(15000), 0)).statusCode).toBe(200);

    // Books and statement agree; the old money from before the start isn't listed as missing from it.
    const ending = 500000 - 7500 + 15000 + 9725;
    const v = await b.ok("GET", `/bank/reconcile?accountId=${b.acct("checking")}&date=${b.today}&endingCents=${ending}`);
    expect(v).toMatchObject({ differenceCents: 0, booksCents: ending, clearedCents: ending, uncleared: [] });
    await b.ok("POST", "/bank/reconcile", { accountId: b.acct("checking"), date: b.today, endingCents: ending });
    expect((await b.req("POST", "/ledger/opening", b.open([["checking", 1], ["cash", 6000], ["card_clearing", 15000]]))).statusCode).toBe(409);
    // Another account can still change.
    await b.ok("POST", "/ledger/opening", b.open([["checking", 500000], ["cash", 0], ["card_clearing", 15000]]));
    expect(await b.balance("cash")).toBe(0);
  });

  it("replaces an opening saved before this change, and undoing a match puts the check back", async () => {
    const b = await business("Opening Older Massage");
    // As the old screen left it: an entry with no id of its own.
    const old = (await db.query("INSERT INTO journal_entries (business_id, entry_date, basis, source) VALUES ($1, $2, 'both', 'opening') RETURNING id", [b.businessId, b.start])).rows[0].id;
    await db.query("INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES ($1, $2, 90000, 0), ($1, $3, 0, 90000)", [old, b.acct("checking"), b.acct("opening_equity")]);
    await b.ok("POST", "/ledger/opening", b.open([["checking", 500000]]));
    expect(await b.balance("checking")).toBe(500000);

    await b.ok("POST", "/bank/import", { accountId: b.acct("checking"), lines: [b.line(1, -5000, "FAKE OILS")] });
    expect(await b.balance("checking")).toBe(495000);
    const l = (await b.ok("GET", `/bank/lines?accountId=${b.acct("checking")}&show=all`)).lines[0];
    await b.ok("POST", `/bank/lines/${l.id}/undo`, {});
    expect(await b.balance("checking")).toBe(500000);
  });

  it("win over an earlier QuickBooks opening, bank lines and reconciling from before; later matching works in closed books", async () => {
    const b = await business("Opening Import Massage");
    const early = plus(b.start, -8);
    const imp = await b.req("POST", "/qb-imports", { asOf: early });
    expect(imp.statusCode, imp.body).toBeLessThan(300);
    await b.ok("POST", `/qb-imports/${imp.json().id}/accounts`, { withBalances: true, accounts: [{ name: "Checking", accountId: b.acct("checking"), cents: 70000 }] });
    expect(await b.balance("checking")).toBe(95000);
    // December's statement was read and reconciled in the app: 700 + 300 - 50.
    await b.ok("POST", "/bank/import", { accountId: b.acct("checking"), lines: [b.line(-5, 30000, "FAKE EARLY DEPOSIT"), b.line(-3, -5000, "FAKE EARLY OILS")] });
    await b.ok("POST", "/bank/reconcile", { accountId: b.acct("checking"), date: plus(b.start, -1), endingCents: 95000 });

    expect((await b.req("POST", "/ledger/opening", b.open([["checking", 500000]], early))).statusCode).toBe(409);
    await b.ok("POST", "/expenses", { date: plus(b.start, -1), category: "supplies", amountCents: 4000, method: "bank" });
    await b.ok("POST", "/ledger/opening", b.open([["checking", 500000]]));
    expect(await b.balance("checking")).toBe(500000);
    await b.move(plus(b.start, 1), "checking", "sales_other", 2500);
    await b.ok("POST", "/bank/import", { accountId: b.acct("checking"), lines: [b.line(1, 2500, "FAKE DEPOSIT")] });
    const v = await b.ok("GET", `/bank/reconcile?accountId=${b.acct("checking")}&date=${b.today}&endingCents=502500`);
    expect(v).toMatchObject({ differenceCents: 0, booksCents: 502500, openCount: 0, uncleared: [] });

    await b.ok("PUT", "/ledger/settings", { entityType: "sole_owner", booksStart: b.start, closedThrough: b.start });
    expect(await b.ok("POST", "/bank/import", { accountId: b.acct("checking"), lines: [b.line(3, -4000, "FAKE LATE CHECK")] })).toMatchObject({ matched: 1 });
  });
});
