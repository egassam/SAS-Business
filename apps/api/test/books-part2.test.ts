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

async function business(name: string) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const req = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const ok = async (method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => {
    const r = await req(method, url, payload);
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const day = (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD') AS d")).rows[0]!.d;
  return { businessId, req, ok, day };
}
type Line = { code: string; name: string; cents: number };
const find = (list: Line[], name: string) => list.find((x) => x.name === name)?.cents;

// Fake data only.
describe("books part 2", () => {
  it("sole owner: owner money, the balance sheet and profit and loss by Schedule C line", async () => {
    const { businessId, req, ok, day } = await business("Owner Money Massage");
    const accounts = (await req("GET", "/ledger/accounts")).json();
    expect(accounts.taxForm).toBe("schedule_c");
    const acct = (key: string) => (accounts.accounts as Array<{ id: string; key: string; taxLine: string | null }>).find((a) => a.key === key)!;
    expect(acct("expense_rent").taxLine).toBe("20b");
    expect(acct("checking").taxLine).toBeNull();

    await ok("POST", "/ledger/owner-money", { date: day, kind: "in", amountCents: 500000, accountId: acct("checking").id, memo: "Fake savings put in" });
    const draw = (await ok("POST", "/ledger/owner-money", { date: day, kind: "out", amountCents: 100000, accountId: acct("checking").id })).id as string;
    expect((await req("POST", "/ledger/owner-money", { date: day, kind: "out", amountCents: 100, accountId: acct("receivable").id })).statusCode).toBe(200);
    expect((await req("POST", "/ledger/owner-money", { date: day, kind: "out", amountCents: 100, accountId: acct("credit_card").id })).statusCode).toBe(400);
    expect((await req("POST", "/ledger/owner-money", { date: day, kind: "out", amountCents: 100, owner: 3, accountId: acct("checking").id })).statusCode).toBe(400);
    await ok("POST", "/expenses", { date: day, category: "rent", amountCents: 120000, method: "bank" });
    await ok("POST", "/sales", { lines: [{ kind: "service", name: "Fake massage", unitCents: 9000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 9000 }] });

    const list = (await req("GET", `/ledger/owner-money?from=${day}&to=${day}`)).json();
    expect(list.inCents).toBe(500000);
    expect(list.outCents).toBe(100100);
    expect(list.rows.find((r: { kind: string }) => r.kind === "in").memo).toBe("Fake savings put in");

    let bs = (await req("GET", `/ledger/balance-sheet?date=${day}&basis=cash`)).json();
    expect(bs.sheet.assetsCents).toBe(bs.sheet.liabilitiesCents + bs.sheet.equityCents);
    expect(find(bs.sheet.equity, "Owner's investment")).toBe(500000);
    expect(find(bs.sheet.equity, "Owner's draws")).toBe(-100100);
    expect(find(bs.sheet.equity, "Profit this year")).toBe(9000 - 120000);
    expect(find(bs.sheet.assets, "Checking")).toBe(500000 - 100000 - 120000);

    // Undo the draw: its entry is reversed.
    await ok("DELETE", `/ledger/owner-money/${draw}`);
    bs = (await req("GET", `/ledger/balance-sheet?date=${day}&basis=cash&compare=2000-01-01`)).json();
    expect(find(bs.sheet.equity, "Owner's draws")).toBe(-100);
    expect(bs.compare.sheet.assetsCents).toBe(0);

    // Tax lines: change rent to Other expenses; a line from another return is refused.
    let tl = (await req("GET", `/ledger/tax-lines?from=${day}&to=${day}&basis=cash`)).json();
    expect(tl.lines.find((x: { id: string }) => x.id === "20b").cents).toBe(120000);
    expect(tl.lines.find((x: { id: string }) => x.id === "1").cents).toBe(9000);
    expect(tl.profitCents).toBe(9000 - 120000);
    expect((await req("PATCH", `/ledger/accounts/${acct("expense_rent").id}`, { taxLine: "16a" })).statusCode).toBe(400);
    await ok("PATCH", `/ledger/accounts/${acct("expense_rent").id}`, { taxLine: "27a" });
    tl = (await req("GET", `/ledger/tax-lines?from=${day}&to=${day}&basis=cash`)).json();
    expect(tl.lines.find((x: { id: string }) => x.id === "27a").cents).toBe(120000);
    expect((await req("GET", "/ledger/accounts")).json().accounts.find((a: { key: string }) => a.key === "expense_rent").taxLineChosen).toBe(true);
    await ok("PATCH", `/ledger/accounts/${acct("expense_rent").id}`, { taxLine: null });
    expect((await req("GET", "/ledger/accounts")).json().accounts.find((a: { key: string }) => a.key === "expense_rent").taxLine).toBe("20b");

    // Owners list is only for partnerships and corporations.
    expect((await req("PUT", "/ledger/owners", { owners: [{ name: "Fake Owner", shareBps: 10000 }] })).statusCode).toBe(409);
    const audit = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'ledger.owner%'", [businessId])).rows);
    expect(audit).not.toContain("Fake savings");
  });

  it("partnership: partners and shares, owner money per partner, and last year's profit split into capital", async () => {
    const { businessId, req, ok, day } = await business("Partner Books Spa");
    await ok("PUT", "/ledger/settings", { entityType: "partnership", booksStart: null, closedThrough: null });
    expect((await req("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 6000 }, { name: "Fake Ben", shareBps: 3000 }] })).statusCode).toBe(400);
    expect((await req("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 10000 }] })).statusCode).toBe(400);
    await ok("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 6000 }, { name: "Fake Ben", shareBps: 4000 }] });
    const owners = (await req("GET", "/ledger/owners")).json();
    expect(owners.owners.map((o: { name: string }) => o.name)).toEqual(["Fake Ana", "Fake Ben"]);
    expect((await db.query("SELECT name_enc FROM business_owners WHERE business_id = $1", [businessId])).rows[0].name_enc).not.toContain("Ana");
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string; name: string }>;
    const acct = (key: string) => accounts.find((a) => a.key === key)!;
    expect(acct("capital_0").name).toBe("Capital: Fake Ana");
    expect(acct("draws_1").name).toBe("Draws: Fake Ben");
    expect(accounts.find((a) => a.key === "owner_draws")).toBeUndefined();

    // Last year: $1,000 of sales and $100 of rent (typed entries), and Ana took $200 out.
    const lastYear = `${Number(day.slice(0, 4)) - 1}-06-01`;
    await ok("POST", "/ledger/entries", { date: lastYear, lines: [{ accountId: acct("checking").id, debitCents: 100000, creditCents: 0 }, { accountId: acct("sales_services").id, debitCents: 0, creditCents: 100000 }] });
    await ok("POST", "/ledger/entries", { date: lastYear, lines: [{ accountId: acct("expense_rent").id, debitCents: 10000, creditCents: 0 }, { accountId: acct("checking").id, debitCents: 0, creditCents: 10000 }] });
    await ok("POST", "/ledger/owner-money", { date: lastYear, kind: "out", amountCents: 20000, owner: 0, accountId: acct("checking").id });
    // This year Ben puts $500 in.
    await ok("POST", "/ledger/owner-money", { date: day, kind: "in", amountCents: 50000, owner: 1, accountId: acct("checking").id });

    const bs = (await req("GET", `/ledger/balance-sheet?date=${day}&basis=accrual`)).json().sheet;
    expect(bs.assetsCents).toBe(bs.liabilitiesCents + bs.equityCents);
    // Profit $900: Ana 60% = $540 less her $200 draw; Ben 40% = $360 plus $500 put in.
    expect(find(bs.equity, "Capital: Fake Ana")).toBe(54000 - 20000);
    expect(find(bs.equity, "Capital: Fake Ben")).toBe(36000 + 50000);
    expect(find(bs.equity, "Draws: Fake Ana")).toBeUndefined();
    expect(find(bs.equity, "Retained earnings")).toBeUndefined();
    // Seeing it again posts nothing more.
    const closes = async () => Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1 AND source = 'year_close' AND reversed_by IS NULL", [businessId])).rows[0].count);
    expect(await closes()).toBe(2);
    await req("GET", `/ledger/balance-sheet?date=${day}&basis=cash`);
    expect(await closes()).toBe(2);
    // A late change to last year reposts its close.
    await ok("POST", "/ledger/entries", { date: lastYear, lines: [{ accountId: acct("expense_rent").id, debitCents: 10000, creditCents: 0 }, { accountId: acct("checking").id, debitCents: 0, creditCents: 10000 }] });
    const bs2 = (await req("GET", `/ledger/balance-sheet?date=${day}&basis=cash`)).json().sheet;
    expect(find(bs2.equity, "Capital: Fake Ana")).toBe(48000 - 20000);

    // Tax lines on Form 1065.
    expect((await req("GET", `/ledger/tax-lines?from=${lastYear}&to=${lastYear}&basis=cash`)).json().form).toBe("1065");
    // A third partner can be added; a partner with money in the books can't be removed.
    await ok("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 5000 }, { name: "Fake Ben", shareBps: 3000 }, { name: "Fake Cy", shareBps: 2000 }] });
    await ok("POST", "/ledger/owner-money", { date: day, kind: "in", amountCents: 1000, owner: 2, accountId: acct("checking").id });
    const removing = await req("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 5000 }, { name: "Fake Ben", shareBps: 5000 }] });
    expect(removing.statusCode).toBe(409);
    expect(removing.json().message).toContain("Owner 3 has money in the books");
    const audit = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'ledger.%'", [businessId])).rows);
    expect(audit).not.toContain("Fake");
  });
});
