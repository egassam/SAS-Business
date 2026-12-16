import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { estTaxDue, estTaxReminderEmail, remindEstimatedTax } from "../src/estimated-tax.js";
import { H, setupApp, signUp } from "./helpers.js";

// Quarterly estimated taxes and the look-only accountant (Replace QuickBooks part 7). Fake data only.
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

async function business(name: string) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const req = as(cookie);
  const ok = async (method: "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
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
  const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
  const acct = (key: string) => accounts.find((a) => a.key === key)!.id;
  const income = (date: string, cents: number) =>
    ok("POST", "/ledger/entries", { date, lines: [{ accountId: acct("checking"), debitCents: cents, creditCents: 0 }, { accountId: acct("sales_services"), debitCents: 0, creditCents: cents }] });
  return { businessId, req, ok, member, income };
}

describe("estimated taxes (part 7)", () => {
  it("works out a sole owner's year both ways, tracks payments, and the accountant only looks", async () => {
    const { businessId, req, ok, member, income } = await business("Est Tax Fake Massage");
    await income("2025-03-01", 8_000_000);

    let s = (await req("GET", "/estimated-tax/2025")).json();
    expect(s.profitSoFar).toBe(8_000_000);
    expect(s.projectedProfit).toBe(8_000_000);
    expect(s.tableExact).toBe(false);
    expect(s.people).toHaveLength(1);
    // Worked by hand in the core tests: $11,303.64 self-employment tax + $7,526.60 income tax.
    expect(s.people[0].projectedTax).toBe(1_883_024);
    expect(s.people[0].federal.map((q: { suggested: number }) => q.suggested)).toEqual([470_756, 941_512, 1_412_268, 1_883_024]);
    expect(s.dues).toEqual(["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"]);

    // Safe harbor: 110% of last year's $20,000 (income over $150,000), less $2,000 withheld; 5% state.
    s = await ok("PUT", "/estimated-tax/2025", { method: "safe_harbor", stateRateBps: 500, people: [{ idx: 0, status: "married_joint", lastYearTax: 2_000_000, lastYearIncome: 16_000_000, withholding: 200_000 }] });
    expect(s.people[0].usedMethod).toBe("safe_harbor");
    expect(s.people[0].annual).toBe(2_000_000);
    expect(s.people[0].stateAnnual).toBe(400_000);
    const stored = (await db.query("SELECT people_enc FROM est_tax_settings WHERE business_id = $1", [businessId])).rows[0].people_enc as string;
    expect(stored).not.toContain("married");

    const pay = await ok("POST", "/estimated-tax/2025/payments", { quarter: 1, kind: "federal", paidOn: "2025-04-14", amountCents: 600_000 });
    s = (await req("GET", "/estimated-tax/2025")).json();
    expect(s.people[0].federal[1].suggested).toBe(1_000_000 - 600_000);
    expect(s.payments).toHaveLength(1);

    // The accountant sees it all and changes nothing.
    const acc = await member("accountant");
    expect((await acc("GET", "/estimated-tax/2025")).statusCode).toBe(200);
    expect((await acc("GET", "/ledger/accounts")).statusCode).toBe(200);
    expect((await acc("GET", "/ledger/trial-balance?through=2025-12-31&basis=cash")).statusCode).toBe(200);
    expect((await acc("PUT", "/estimated-tax/2025", { method: "projection", stateRateBps: 0, people: [] })).statusCode).toBe(403);
    expect((await acc("POST", "/estimated-tax/2025/payments", { quarter: 2, kind: "federal", paidOn: "2025-06-14", amountCents: 100 })).statusCode).toBe(403);
    expect((await acc("DELETE", `/estimated-tax/2025/payments/${pay.id}`)).statusCode).toBe(403);
    expect((await acc("GET", "/estimated-tax-due")).statusCode).toBe(403);
    expect((await acc("POST", "/ledger/entries", { date: "2025-05-01", lines: [] })).statusCode).toBe(403);
    expect((await acc("GET", "/clients")).statusCode).toBe(403);
    // Not a provider: not bookable.
    const staff = (await req("GET", "/staff")).json().staff as Array<{ role?: string }>;
    expect(staff.some((x) => x.role === "accountant")).toBe(false);

    await ok("DELETE", `/estimated-tax/2025/payments/${pay.id}`);
    expect((await req("GET", "/estimated-tax/2025")).json().payments).toHaveLength(0);
    const audits = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'est_tax.%'", [businessId])).rows;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["est_tax.view", "est_tax.settings_save", "est_tax.payment_add", "est_tax.payment_remove"]));
    expect(JSON.stringify(audits)).not.toContain("married");
  });

  it("an accountant can be invited from the team screen", async () => {
    const { req } = await business("Est Tax Invite Fake");
    const r = await req("POST", "/team/invites", { name: "Fake Accountant", email: `acct-${Date.now()}@example.com`, role: "accountant", specialty: null });
    expect(r.statusCode).toBe(201);
  });

  it("the home card and reminder: 7 days before, until paid; only quarters due after turning it on", async () => {
    const { businessId, ok, income } = await business("Est Tax Due Fake");
    await income("2026-02-01", 1_000_000);
    await ok("PUT", "/estimated-tax/2026", { method: "projection", stateRateBps: 0, people: [{ idx: 0, status: "single" }] });
    expect(await estTaxDue(db, crypto, businessId, "2026-12-16")).toBeNull();
    // $10,000 profit: 92.35% = $9,235; 15.3% = $1,412.96; no income tax under the standard deduction.
    const due = await estTaxDue(db, crypto, businessId, "2027-01-10");
    expect(due).toEqual({ year: 2026, quarter: 4, due: "2027-01-15", federalCents: 141_296, stateCents: 0, late: false });
    // Without email set up nothing is sent or marked.
    expect((await remindEstimatedTax(db, crypto, "https://example.com", "2027-01-10")).sent).toBe(0);
    expect((await db.query("SELECT 1 FROM est_tax_reminders WHERE business_id = $1", [businessId])).rowCount).toBe(0);
    // Still shown after the date until paid.
    expect((await estTaxDue(db, crypto, businessId, "2027-02-01"))?.late).toBe(true);
    await ok("POST", "/estimated-tax/2026/payments", { quarter: 4, kind: "federal", paidOn: "2027-01-12", amountCents: 141_296 });
    expect(await estTaxDue(db, crypto, businessId, "2027-01-10")).toBeNull();

    const email = estTaxReminderEmail({ business: "Est Tax Due Fake", due: due!, link: "https://example.com/accounting/books/estimated-tax" });
    expect(email.subject).toBe("Est Tax Due Fake: estimated tax due January 15, 2027");
    expect(email.text).toContain("Suggested federal payment: $1,412.96.");
    expect(email.text).toContain("an estimate, not tax advice");
  });

  it("C-corps pay 21% with a December date; partnerships need their partners first", async () => {
    const c = await business("Est Tax Corp Fake");
    await c.ok("PUT", "/ledger/settings", { entityType: "c_corp", booksStart: null, closedThrough: null });
    await c.income("2025-05-01", 10_000_000);
    const s = (await c.req("GET", "/estimated-tax/2025")).json();
    expect(s.people[0].name).toBe("The business");
    expect(s.people[0].projectedTax).toBe(2_100_000);
    expect(s.dues[3]).toBe("2025-12-15");

    const p = await business("Est Tax Partners Fake");
    await p.ok("PUT", "/ledger/settings", { entityType: "partnership", booksStart: null, closedThrough: null });
    const ps = (await p.req("GET", "/estimated-tax/2025")).json();
    expect(ps.needsOwners).toBe(true);
    expect(ps.people).toHaveLength(0);
    await p.ok("PUT", "/ledger/owners", { owners: [{ name: "Fake Ana", shareBps: 6000 }, { name: "Fake Ben", shareBps: 4000 }] });
    await p.income("2025-05-01", 10_000_000);
    const ps2 = (await p.req("GET", "/estimated-tax/2025")).json();
    expect(ps2.people.map((x: { businessIncome: number }) => x.businessIncome)).toEqual([6_000_000, 4_000_000]);
    expect(ps2.people[0].seTax).toBeGreaterThan(0);
  });
});
