import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for the business's own Stripe account: one paid payout. Fake keys and fake data only.
const KEY = "sk_test_bank";
// Noon on today's date in the business's time zone (Chicago), so the test passes at any hour.
const chicagoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const noonToday = Math.floor(Date.parse(`${chicagoToday}T18:00:00Z`) / 1000);
const payouts = [
  { id: "po_fake_1", amount: 9420, arrival_date: noonToday, status: "paid", created: noonToday - 86400 },
  { id: "po_fake_2", amount: 5000, arrival_date: noonToday + 3 * 86400, status: "in_transit", created: noonToday },
];
const txns: Record<string, object[]> = {
  po_fake_1: [
    { id: "txn_fake_charge", type: "charge", amount: 10000, fee: 580 },
    { id: "txn_fake_payout", type: "payout", amount: -9420, fee: 0 },
  ],
};
let server: Server;
let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { type: "invalid_request_error", message: "bad key" } });
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/v1/payment_intents") return send(200, { data: [], has_more: false });
      if (url.pathname === "/v1/payouts") return send(200, { data: payouts, has_more: false });
      if (url.pathname === "/v1/balance_transactions") return send(200, { data: txns[url.searchParams.get("payout") ?? ""] ?? [], has_more: false });
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  ({ app, db } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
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
  return { businessId, req, ok, member, day };
}

describe("bank and card accounts", () => {
  it("brings in a statement, matches, sorts with rules, reads Stripe payouts, and reconciles", async () => {
    const { businessId, req, ok, member, day } = await business("Bank Lines Massage");
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
    const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
    const checking = acct("checking");
    const bank = (await req("GET", "/bank")).json();
    expect(bank.accounts.map((a: { key: string }) => a.key)).toEqual(["checking", "savings", "cash", "credit_card", "loans"]);
    expect(bank.payouts).toMatchObject({ connected: false, accountId: checking });

    await ok("POST", "/expenses", { date: day, category: "rent", amountCents: 120000, method: "bank" });
    await ok("POST", "/sales", { lines: [{ kind: "service", name: "Fake massage", unitCents: 10000, quantity: 1, taxable: false }], payments: [{ method: "card_external", amountCents: 10000 }] });

    const lines = [
      { date: day, amountCents: -120000, description: "ACH RENT FAKE LANDLORD LLC", ref: null },
      { date: day, amountCents: -2599, description: "POS PURCHASE FAKE OFFICE STORE #123", ref: null },
      { date: day, amountCents: -2599, description: "POS PURCHASE FAKE OFFICE STORE #123", ref: null },
      { date: day, amountCents: 50000, description: "TRANSFER FROM SAVINGS", ref: null },
      { date: day, amountCents: 1500, description: "INTEREST PAID", ref: null },
      { date: day, amountCents: -30000, description: "ZELLE TO FAKE OWNER", ref: null },
      { date: day, amountCents: 9420, description: "STRIPE TRANSFER", ref: "fake-fitid-9" },
    ];
    const imp = await ok("POST", "/bank/import", { accountId: checking, lines });
    expect(imp).toMatchObject({ added: 7, duplicates: 0, matched: 1, sorted: 0 });
    expect((await ok("POST", "/bank/import", { accountId: checking, lines })).duplicates).toBe(7);
    expect((await req("POST", "/bank/import", { accountId: acct("card_clearing"), lines })).statusCode).toBe(400);
    expect((await db.query("SELECT description_enc FROM bank_lines WHERE business_id = $1", [businessId])).rows[0].description_enc).not.toContain("FAKE");

    let open = (await req("GET", `/bank/lines?accountId=${checking}`)).json().lines as Array<{ id: string; description: string; amountCents: number; ruleText: string }>;
    expect(open).toHaveLength(6);
    const line = (text: string) => open.find((l) => l.description.includes(text))!;
    expect(line("OFFICE").ruleText).toBe("fake office store");

    // A money-in line can't be an expense.
    expect((await req("POST", `/bank/lines/${line("INTEREST").id}/sort`, { action: { kind: "expense", category: "supplies" } })).statusCode).toBe(400);
    // Supplies, and a rule for the store: the second purchase is sorted by it.
    const sorted = await ok("POST", `/bank/lines/${line("OFFICE").id}/sort`, { action: { kind: "expense", category: "supplies" }, rule: { text: "fake office store", direction: "out" } });
    expect(sorted.alsoSorted).toBe(1);
    const ex = (await db.query("SELECT amount_cents, method, ledger_account_id, vendor_enc FROM expenses WHERE business_id = $1 AND category = 'supplies'", [businessId])).rows;
    expect(ex).toHaveLength(2);
    expect(ex[0]).toMatchObject({ amount_cents: 2599, method: "bank", ledger_account_id: checking });
    expect(ex[0].vendor_enc).not.toContain("OFFICE");
    await ok("POST", `/bank/lines/${line("SAVINGS").id}/sort`, { action: { kind: "transfer", accountId: acct("savings") } });
    expect((await req("POST", `/bank/lines/${line("INTEREST").id}/sort`, { action: { kind: "income", accountId: acct("savings") } })).statusCode).toBe(400);
    await ok("POST", `/bank/lines/${line("INTEREST").id}/sort`, { action: { kind: "income", accountId: acct("interest_earned") } });
    await ok("POST", `/bank/lines/${line("ZELLE").id}/sort`, { action: { kind: "owner", owner: 0 } });
    open = (await req("GET", `/bank/lines?accountId=${checking}`)).json().lines;
    expect(open.map((l) => l.description)).toEqual(["STRIPE TRANSFER"]);
    // A rule found later, on a new statement, sorts the line on the way in.
    const later = await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: day, amountCents: -1000, description: "FAKE OFFICE STORE #9", ref: null }] });
    expect(later).toMatchObject({ added: 1, sorted: 1 });

    // Stripe payouts: connect, read; the paid one is posted and matched to the bank line.
    expect((await req("PUT", "/stripe", { publishableKey: "pk_test_bank", secretKey: KEY })).statusCode).toBe(200);
    const po = await ok("POST", "/bank/payouts/sync");
    expect(po).toMatchObject({ payouts: 2, posted: 1 });
    expect((await req("GET", `/bank/lines?accountId=${checking}`)).json().lines).toHaveLength(0);
    const all = (await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines as Array<{ description: string; status: string; matched: { source: string } | null }>;
    expect(all.find((l) => l.description === "STRIPE TRANSFER")!.matched!.source).toBe("stripe_payout");
    // Reading again changes nothing.
    await ok("POST", "/bank/payouts/sync");
    expect(Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'stripe_payout'", [businessId])).rows[0].count)).toBe(1);

    // Books still equal Profit and loss (Stripe's fee counted, interest and supplies too).
    const check = (await req("GET", `/ledger/check?from=${day}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    const tb = (await req("GET", `/ledger/trial-balance?through=${day}&basis=cash`)).json();
    const row = (name: string) => (tb.rows as Array<{ name: string; debitCents: number; creditCents: number }>).find((r) => r.name === name);
    expect(row("Card and payment fees")?.debitCents).toBe(580);
    expect(row("Card payments on the way")).toBeUndefined();

    // Reconcile: the ending balance must agree with what's cleared.
    const ending = -120000 - 2599 * 2 - 1000 + 50000 + 1500 - 30000 + 9420;
    const bad = (await req("GET", `/bank/reconcile?accountId=${checking}&date=${day}&endingCents=${ending + 1}`)).json();
    expect(bad).toMatchObject({ openCount: 0, differenceCents: 1, clearedCents: ending });
    expect((await req("POST", "/bank/reconcile", { accountId: checking, date: day, endingCents: ending + 1 })).statusCode).toBe(409);
    const admin = await member("admin");
    expect((await admin("POST", "/bank/reconcile", { accountId: checking, date: day, endingCents: ending })).statusCode).toBe(403);
    const bookkeeper = await member("bookkeeper");
    const rec = (await bookkeeper("POST", "/bank/reconcile", { accountId: checking, date: day, endingCents: ending })).json();
    expect(rec.id).toBeTruthy();
    // Locked until undone.
    const zelleId = (await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines.find((l: { description: string }) => l.description === "ZELLE TO FAKE OWNER").id;
    expect((await req("POST", `/bank/lines/${zelleId}/undo`)).statusCode).toBe(409);
    const report = (await req("GET", `/bank/reconciliations/${rec.id}`)).json();
    expect(report).toMatchObject({ endingCents: ending, clearedCents: ending, undone: false });
    expect(report.lines).toHaveLength(8);
    expect((await req("GET", `/bank/reconciliations?accountId=${checking}`)).json().reconciliations[0].canUndo).toBe(true);
    await ok("POST", `/bank/reconciliations/${rec.id}/undo`);
    // Undo a sort: the owner money is removed.
    await ok("POST", `/bank/lines/${zelleId}/undo`);
    expect(Number((await db.query("SELECT count(*) FROM owner_money WHERE business_id = $1 AND deleted_at IS NULL", [businessId])).rows[0].count)).toBe(0);
    expect((await req("GET", `/bank/lines?accountId=${checking}`)).json().lines).toHaveLength(1);

    // Rules can be listed and removed. Audits carry ids and counts, never descriptions.
    const rules = (await req("GET", "/bank/rules")).json().rules;
    expect(rules).toHaveLength(1);
    await ok("DELETE", `/bank/rules/${rules[0].id}`);
    const audit = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'bank.%'", [businessId])).rows);
    expect(audit).not.toContain("FAKE");
    expect(audit).not.toContain("office");
  });

  it("recognizes a transfer between its own accounts, says why, and leaves alone what someone undid (review ideas 16 and 17)", async () => {
    const { req, ok, day } = await business("Bank Transfer Spa");
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
    const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
    const [checking, savings] = [acct("checking"), acct("savings")];
    type L = { id: string; description: string; status: string; how: string | null; otherAccount: string | null; suggestedTransfer: { account: string } | null; ruleWords: string | null };
    const lines = async (id: string) => (await req("GET", `/bank/lines?accountId=${id}&show=all`)).json().lines as L[];
    const inn = (accountId: string, amountCents: number, description: string, date = day) => ok("POST", "/bank/import", { accountId, lines: [{ date, amountCents, description, ref: null }] });
    const balance = async (id: string) => (await req("GET", "/bank")).json().accounts.find((a: { id: string }) => a.id === id).booksCents as number;

    expect(await inn(checking, -50000, "ONLINE TRANSFER TO FAKE SAV")).toMatchObject({ transfers: 0 });
    expect(await inn(savings, 50000, "DEPOSIT")).toMatchObject({ transfers: 1 });
    expect((await lines(checking))[0]).toMatchObject({ status: "sorted", how: "transfer", otherAccount: "Savings" });
    expect((await lines(savings))[0]).toMatchObject({ status: "matched", how: "transfer", otherAccount: "Checking" });
    // Counted once.
    expect([await balance(checking), await balance(savings)]).toEqual([-50000, 50000]);

    // Undone: both lines are open again, only suggested, and bringing in more doesn't do it over.
    await ok("POST", `/bank/lines/${(await lines(checking))[0]!.id}/undo`);
    expect(await balance(savings)).toBe(0);
    expect((await lines(savings))[0]).toMatchObject({ status: "open", how: null, suggestedTransfer: { account: "Checking" } });
    expect(await inn(checking, -700, "FAKE PARKING")).toMatchObject({ transfers: 0 });
    // One tap from either side.
    await ok("POST", `/bank/lines/${(await lines(savings))[0]!.id}/sort`, { action: { kind: "transfer", accountId: checking } });
    expect((await lines(checking)).find((l) => l.description.includes("TRANSFER"))).toMatchObject({ status: "matched", how: "transfer" });
    expect([await balance(checking), await balance(savings)]).toEqual([-50000, 50000]);

    // A rule says which words; undone, the rule leaves that line alone.
    const parking = (await lines(checking)).find((l) => l.description === "FAKE PARKING")!;
    await ok("POST", `/bank/lines/${parking.id}/sort`, { action: { kind: "expense", category: "supplies" }, rule: { text: "fake parking", direction: "out" } });
    await inn(checking, -800, "FAKE PARKING LOT 2");
    const second = (await lines(checking)).find((l) => l.description === "FAKE PARKING LOT 2")!;
    expect(second).toMatchObject({ how: "rule", ruleWords: "fake parking" });
    await ok("POST", `/bank/lines/${second.id}/undo`);
    await inn(checking, -900, "FAKE PARKING LOT 3");
    const now = await lines(checking);
    expect(now.find((l) => l.id === second.id)!.status).toBe("open");
    expect(now.find((l) => l.description === "FAKE PARKING LOT 3")!.status).toBe("sorted");
  });

  it("says what could explain a difference when reconciling (review idea 18)", async () => {
    const { req, ok, day } = await business("Bank Steps Spa");
    const checking = ((await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>).find((a) => a.key === "checking")!.id;
    await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: day, amountCents: 1500, description: "FAKE INTEREST", ref: null }, { date: day, amountCents: -400, description: "FAKE FEE", ref: null }] });
    const view = async (endingCents: number) => (await req("GET", `/bank/reconcile?accountId=${checking}&date=${day}&endingCents=${endingCents}`)).json();
    expect(await view(1100)).toMatchObject({ openCount: 2, hints: [] });
    const open = (await req("GET", `/bank/lines?accountId=${checking}`)).json().lines as Array<{ id: string; description: string }>;
    await ok("POST", `/bank/lines/${open.find((l) => l.description === "FAKE INTEREST")!.id}/sort`, { action: { kind: "owner", owner: 0 } });
    await ok("POST", `/bank/lines/${open.find((l) => l.description === "FAKE FEE")!.id}/sort`, { action: { kind: "ignore" } });
    const v = await view(1100);
    expect(v.differenceCents).toBe(-400);
    expect(v.hints[0]).toMatchObject({ kind: "ignored", description: "FAKE FEE", cents: -400 });
    expect((await view(1500)).hints).toEqual([]);
  });

  it("a matched entry that changes follows the new one; deleting a sorted expense opens its line", async () => {
    const { businessId, req, ok, day } = await business("Bank Follow Spa");
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
    const checking = accounts.find((a) => a.key === "checking")!.id;
    const exp = (await ok("POST", "/expenses", { date: day, category: "rent", amountCents: 50000, method: "bank" })).id as string;
    await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: day, amountCents: -50000, description: "FAKE RENT", ref: null }, { date: day, amountCents: -700, description: "FAKE COFFEE", ref: null }] });
    // Matched; then the expense's note changes (entry the same), and its date moves (entry redone): still matched.
    const before = (await db.query("SELECT entry_id FROM bank_lines WHERE business_id = $1 AND status = 'matched'", [businessId])).rows[0].entry_id;
    const yesterday = new Date(Date.parse(`${day}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
    await ok("PUT", `/expenses/${exp}`, { date: yesterday, category: "rent", amountCents: 50000, method: "bank" });
    const lines = (await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines as Array<{ id: string; description: string; status: string; matched: { entryId: string } | null }>;
    const rent = lines.find((l) => l.description === "FAKE RENT")!;
    expect(rent.status).toBe("matched");
    expect(rent.matched!.entryId).not.toBe(before);
    // Coffee as meals, then the expense is deleted on the Expenses screen: the line is open again.
    const coffee = lines.find((l) => l.description === "FAKE COFFEE")!;
    await ok("POST", `/bank/lines/${coffee.id}/sort`, { action: { kind: "expense", category: "meals" } });
    const coffeeExpense = (await db.query("SELECT expense_id FROM bank_lines WHERE id = $1", [coffee.id])).rows[0].expense_id;
    await ok("DELETE", `/expenses/${coffeeExpense}`);
    expect((await req("GET", `/bank/lines?accountId=${checking}`)).json().lines.map((l: { description: string }) => l.description)).toEqual(["FAKE COFFEE"]);
    // Candidates for a line: the books' entries on the account, same amount first.
    await ok("POST", "/expenses", { date: day, category: "meals", amountCents: 700, method: "bank" });
    const cands = (await req("GET", `/bank/lines/${coffee.id}/candidates`)).json().candidates;
    expect(cands[0]).toMatchObject({ cents: -700, sameAmount: true, source: "expense" });
    await ok("POST", `/bank/lines/${coffee.id}/match`, { entryId: cands[0].entryId });
    expect((await req("GET", `/bank/lines?accountId=${checking}`)).json().lines).toHaveLength(0);
  });
});
