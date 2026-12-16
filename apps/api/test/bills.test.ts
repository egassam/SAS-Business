import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDaysTo } from "@sas/core";
import { billReminderEmail, postDueBillRepeats, remindBills } from "../src/bills.js";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake vendors, fake tax IDs, fake data only.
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

const expensesOn = async (req: Awaited<ReturnType<typeof business>>["req"], day: string) =>
  (await req("GET", `/reports/profit-loss?from=${day}&to=${day}`)).json().summary.find((s: { label: string }) => s.label === "Expenses").cents as number;

describe("bills and vendors", () => {
  it("keeps vendors with encrypted 1099 details, takes bills and part payments, and keeps the books equal to P&L", async () => {
    const { businessId, req, ok, member, day, acct } = await business("Bills Fake Massage");
    const v = await ok("POST", "/vendors", { name: "Fake Linen Co", email: "linen@example.com", is1099: true, tin: "12-3456789" });
    const v2 = await ok("POST", "/vendors", { name: "Fake Landlord LLC" });
    expect((await req("POST", "/vendors", { name: "Bad TIN", tin: "12345" })).statusCode).toBe(400);
    const raw = (await db.query("SELECT name_enc, tin_enc, tin_last4 FROM vendors WHERE id = $1", [v.id])).rows[0];
    expect(raw.name_enc).not.toContain("Linen");
    expect(raw.tin_enc).not.toContain("3456789");
    expect(raw.tin_last4).toBe("6789");
    const vendors = (await req("GET", "/vendors")).json().vendors;
    expect(vendors.map((x: { name: string }) => x.name)).toEqual(["Fake Landlord LLC", "Fake Linen Co"]);
    expect(vendors[1]).toMatchObject({ is1099: true, tinLast4: "6789" });
    // Changing other details keeps the tax ID; only the owner sees it whole.
    await ok("PUT", `/vendors/${v.id}`, { name: "Fake Linen Co", phone: "555-0100", is1099: true });
    expect((await req("GET", `/vendors/${v.id}/tin`)).json().ein).toBe("12-3456789");
    const bookkeeper = await member("bookkeeper");
    expect((await bookkeeper("GET", `/vendors/${v.id}/tin`)).statusCode).toBe(403);
    const manager = await member("manager");
    expect((await manager("GET", "/vendors")).statusCode).toBe(200);
    expect((await manager("POST", "/vendors", { name: "Nope" })).statusCode).toBe(403);
    expect(Number((await db.query("SELECT count(*) FROM audit_events WHERE business_id = $1 AND action = 'vendor.tin_view'", [businessId])).rows[0].count)).toBe(1);

    // Cash basis: a bill counts when it is paid.
    await db.query("UPDATE businesses SET accounting_basis = 'cash' WHERE id = $1", [businessId]);
    const due = addDaysTo(day, 2);
    const bill = await ok("POST", "/bills", { vendorId: v.id, date: day, dueDate: due, number: "INV-9", lines: [{ category: "laundry", cents: 30000 }, { category: "supplies", cents: 10000 }] });
    expect((await req("POST", "/bills", { vendorId: v.id, date: day, dueDate: addDaysTo(day, -1), lines: [{ category: "laundry", cents: 100 }] })).statusCode).toBe(400);
    let list = (await req("GET", "/bills")).json();
    expect(list.bills[0]).toMatchObject({ vendor: "Fake Linen Co", number: "INV-9", totalCents: 40000, balanceCents: 40000, state: "due_soon" });
    expect(list.dueSoonCents).toBe(40000);
    expect(await expensesOn(req, day)).toBe(0);
    expect((await req("GET", "/bills/summary")).json().dueSoon).toEqual({ count: 1, cents: 40000 });

    // Part payment from checking, then too much is refused, then the rest from the credit card.
    expect((await req("POST", `/bills/${bill.id}/payments`, { date: day, amountCents: 10000, accountId: acct("payable") })).statusCode).toBe(400);
    await ok("POST", `/bills/${bill.id}/payments`, { date: day, amountCents: 10000, accountId: acct("checking") });
    expect((await req("POST", `/bills/${bill.id}/payments`, { date: day, amountCents: 40000, accountId: acct("checking") })).statusCode).toBe(400);
    expect(await expensesOn(req, day)).toBe(10000);
    let check = (await req("GET", `/ledger/check?from=${day}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    // Can't shrink the bill below what's paid, or delete it with payments.
    expect((await req("PUT", `/bills/${bill.id}`, { vendorId: v.id, date: day, dueDate: due, lines: [{ category: "laundry", cents: 5000 }] })).statusCode).toBe(400);
    expect((await req("DELETE", `/bills/${bill.id}`)).statusCode).toBe(409);
    await ok("POST", `/bills/${bill.id}/payments`, { date: day, amountCents: 30000, accountId: acct("credit_card") });
    list = (await req("GET", "/bills")).json();
    expect(list.bills).toHaveLength(0);
    const all = (await req("GET", "/bills?show=all")).json().bills;
    expect(all[0]).toMatchObject({ state: "paid", paidCents: 40000 });
    expect(await expensesOn(req, day)).toBe(40000);
    check = (await req("GET", `/ledger/check?from=${day}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);

    // 1099: checking counts, the card doesn't; plus a vendor expense paid by bank.
    await ok("POST", "/expenses", { date: day, category: "contract_labor", amountCents: 5000, method: "bank", vendorId: v.id });
    await ok("POST", "/expenses", { date: day, category: "contract_labor", amountCents: 7000, method: "card", vendorId: v.id });
    const year = Number(day.slice(0, 4));
    const f = (await req("GET", `/vendors/1099?year=${year}`)).json();
    expect(f.vendors).toEqual([{ id: v.id, name: "Fake Linen Co", tinLast4: "6789", totalCents: 15000, byCardCents: 37000, needs1099: false, missingTin: false }]);
    expect(f.thresholdCents).toBe(year >= 2026 ? 200000 : 60000);

    // Accrual basis: the bill counts on its date, the payable carries it.
    await db.query("UPDATE businesses SET accounting_basis = 'accrual' WHERE id = $1", [businessId]);
    const b2 = await ok("POST", "/bills", { vendorId: v2.id, date: day, dueDate: addDaysTo(day, 30), lines: [{ category: "rent", cents: 120000 }] });
    expect(await expensesOn(req, day)).toBe(40000 + 5000 + 7000 + 120000);
    check = (await req("GET", `/ledger/check?from=${day}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    const tb = (await req("GET", `/ledger/trial-balance?through=${day}&basis=accrual`)).json();
    expect((tb.rows as Array<{ key?: string; name: string; creditCents: number }>).find((r) => r.name === "Bills to pay")?.creditCents).toBe(120000);

    // Aging, as of 45 days later: the rent bill is 1-30 days late.
    const aging = (await req("GET", `/bills/aging?asOf=${addDaysTo(day, 45)}`)).json();
    expect(aging.rows).toEqual([{ vendorId: v2.id, vendor: "Fake Landlord LLC", buckets: { current: 0, d1_30: 120000, d31_60: 0, d61_90: 0, d90_plus: 0 }, totalCents: 120000 }]);
    // Edit and delete a bill without payments.
    await ok("PUT", `/bills/${b2.id}`, { vendorId: v2.id, date: day, dueDate: addDaysTo(day, 30), lines: [{ category: "rent", cents: 110000 }] });
    expect(await expensesOn(req, day)).toBe(40000 + 5000 + 7000 + 110000);
    await ok("DELETE", `/bills/${b2.id}`);
    expect(await expensesOn(req, day)).toBe(40000 + 5000 + 7000);
    check = (await req("GET", `/ledger/check?from=${day}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);

    // Files: a real PDF header is kept encrypted; anything else is refused.
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(64, 32)]);
    const file = await ok("POST", `/bills/${bill.id}/files`, { dataBase64: pdf.toString("base64") });
    expect(file.mime).toBe("application/pdf");
    expect((await req("POST", `/bills/${bill.id}/files`, { dataBase64: Buffer.from("not a real file at all").toString("base64") })).statusCode).toBe(400);
    const got = await req("GET", `/bills/${bill.id}/files/${file.id}`);
    expect(got.headers["content-type"]).toBe("application/pdf");
    expect(got.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
    await ok("DELETE", `/bills/${bill.id}/files/${file.id}`);
    // Nothing sensitive in audit metadata.
    const meta = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1", [businessId])).rows);
    expect(meta).not.toMatch(/Linen|3456789|INV-9/);
  });

  it("adds repeating bills when they come due, sorts a bank line to a bill, and writes reminders without names", async () => {
    const { businessId, req, ok, day, acct } = await business("Repeat Bills Fake");
    const v = await ok("POST", "/vendors", { name: "Fake Software Inc" });
    const start = addDaysTo(day, -70);
    await db.query("UPDATE ledger_settings SET closed_through = NULL WHERE business_id = $1", [businessId]);
    await ok("POST", "/bills", { vendorId: v.id, date: start, dueDate: addDaysTo(start, 10), lines: [{ category: "software", cents: 2500 }], repeat: "monthly" });
    expect(await postDueBillRepeats(db, crypto, businessId, day)).toBe(2);
    expect(await postDueBillRepeats(db, crypto, businessId, day)).toBe(0);
    const repeats = (await req("GET", "/bill-repeats")).json().repeats;
    expect(repeats).toMatchObject([{ frequency: "monthly", vendor: "Fake Software Inc", totalCents: 2500 }]);
    const bills = (await req("GET", "/bills")).json().bills as Array<{ id: string; date: string; repeating: boolean; state: string }>;
    expect(bills).toHaveLength(3);
    expect(bills.every((b) => b.repeating)).toBe(true);
    await ok("POST", `/bill-repeats/${repeats[0].id}/stop`);
    expect((await req("GET", "/bill-repeats")).json().repeats).toHaveLength(0);

    // A bank line pays the oldest bill; undoing it takes the payment away.
    const checking = acct("checking");
    await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: day, amountCents: -2500, description: "FAKE SOFTWARE INC", ref: null }] });
    const line = (await req("GET", `/bank/lines?accountId=${checking}`)).json().lines[0];
    expect((await req("POST", `/bank/lines/${line.id}/sort`, { action: { kind: "bill", billId: bills[0]!.id }, rule: { text: "fake software", direction: "out" } })).statusCode).toBe(400);
    await ok("POST", `/bank/lines/${line.id}/sort`, { action: { kind: "bill", billId: bills[0]!.id } });
    expect((await req("GET", "/bills")).json().bills).toHaveLength(2);
    const paid = (await req("GET", "/bills?show=all")).json().bills.find((b: { id: string }) => b.id === bills[0]!.id);
    expect((await req("DELETE", `/bills/${paid.id}/payments/${paid.payments[0].id}`)).statusCode).toBe(409);
    const check = (await req("GET", `/ledger/check?from=${start}&to=${day}`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);
    await ok("POST", `/bank/lines/${line.id}/undo`);
    expect((await req("GET", "/bills")).json().bills).toHaveLength(3);

    // Reminders: counts and money only. Without email set up, nothing is sent and nothing is marked.
    const email = billReminderEmail({ business: "Repeat Bills Fake", soon: { count: 1, cents: 2500 }, late: { count: 2, cents: 5000 }, link: "https://example.com/accounting/books/bills" });
    expect(email.subject).toBe("Repeat Bills Fake: bills past due");
    expect(email.text).toContain("2 bills are past due ($50.00)");
    expect(email.text).not.toContain("Fake Software");
    expect((await remindBills(db, crypto, "https://example.com")).sent).toBe(0);
    expect(Number((await db.query("SELECT count(*) FROM bills WHERE business_id = $1 AND reminded_late_at IS NOT NULL", [businessId])).rows[0].count)).toBe(0);
  });
});
