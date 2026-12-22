import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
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

const today = () => new Date().toISOString().slice(0, 10);
const W4 = { form: "2020", filingStatus: "single", multipleJobs: false, dependentsCents: 0, otherIncomeCents: 0, deductionsCents: 0, extraCents: 0, allowances: 0, exempt: false };

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const staff = await signUp(app);
  const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [businessId, staffId]);
  const svc = (await as(cookie)("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id as string;
  return { businessId, req: as(cookie), staffReq: as(staff.cookie), staffId, svc };
}

const settings = { legalName: "Healing Hands LLC", ein: "12-3456789", address: "1 Main St, Austin, TX 78701", payFrequency: "biweekly", depositSchedule: "monthly" };
const employee = (o: object = {}) => ({ kind: "employee", name: "Jordan Lee", tin: "123-45-6789", workState: "TX", hourlyCents: 2500, w4: W4, ...o });

describe("payroll", () => {
  it("is for the owner only", async () => {
    const t = await setup();
    expect((await t.staffReq("GET", "/payroll")).statusCode).toBe(403);
    expect((await t.req("GET", "/payroll")).statusCode).toBe(200);
  });

  it("keeps Social Security numbers, names and W-4s encrypted, and never sends the full number back", async () => {
    const t = await setup();
    expect((await t.req("POST", "/payroll/people", employee({ tin: "" }))).json().message).toMatch(/Social Security number/);
    expect((await t.req("POST", "/payroll/people", employee({ tin: "000-12-3456" }))).statusCode).toBe(400);
    const id = (await t.req("POST", "/payroll/people", employee())).json().id as string;
    const row = (await db.query("SELECT * FROM payroll_people WHERE id = $1", [id])).rows[0];
    expect(row.tin_enc).not.toContain("123456789");
    expect(crypto.decrypt(row.tin_enc)).toBe("123456789");
    expect(row.name_enc).not.toContain("Jordan");
    const got = await t.req("GET", `/payroll/people/${id}`);
    expect(got.body).not.toContain("123456789");
    expect(got.json().tinMasked).toBe("•••-••-6789");
    // Saving without a number keeps the one on file.
    expect((await t.req("PUT", `/payroll/people/${id}`, employee({ tin: "", hourlyCents: 3000 }))).statusCode).toBe(200);
    expect(crypto.decrypt((await db.query("SELECT tin_enc FROM payroll_people WHERE id = $1", [id])).rows[0].tin_enc)).toBe("123456789");
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE resource_id = $1 ORDER BY seq", [id])).rows;
    expect(audit.map((a) => a.action)).toEqual(["payroll.person_create", "payroll.person_view", "payroll.person_update"]);
    expect(JSON.stringify(audit)).not.toMatch(/Jordan|6789/);
  });

  it("starts a pay run with hours from the time clock, for people paid by the hour", async () => {
    const t = await setup();
    await t.req("PUT", "/payroll/settings", settings);
    await t.req("PUT", "/payroll/states/TX", { withholdingAccount: "", unemploymentAccount: "99-999999-9", suiRateBps: 270, suiWageBaseCents: 900000 });
    await t.req("POST", "/payroll/people", employee({ userId: t.staffId }));
    expect((await t.req("POST", "/payroll/tax-tables/US-2026/approve", { revision: 1 })).statusCode).toBe(200);
    await db.query("INSERT INTO time_entries (business_id, user_id, started_at, ended_at) VALUES ($1,$2,'2026-12-14T09:00Z','2026-12-14T16:30Z')", [t.businessId, t.staffId]);
    const id = (await t.req("POST", "/payroll/runs", { periodStart: "2026-12-13", periodEnd: "2026-12-19", payDate: "2026-12-18" })).json().id as string;
    const line = (await t.req("GET", `/payroll/runs/${id}`)).json().lines[0];
    expect(line.work).toMatchObject({ hours: 7.5, overtimeHours: 0 });
    expect(line.check.grossCents).toBe(18750);
  });

  it("runs payroll: hours, commission and tips from checkouts, taxes, approve into Accounting, then void", async () => {
    const t = await setup();
    const day = today();
    expect((await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2026-12-18" })).json().error).toBe("payroll_setup");
    expect((await t.req("PUT", "/payroll/settings", { ...settings, ein: "123" })).statusCode).toBe(400);
    expect((await t.req("PUT", "/payroll/settings", settings)).statusCode).toBe(200);
    expect((await t.req("PUT", "/payroll/states/TX", { withholdingAccount: "", unemploymentAccount: "99-999999-9", suiRateBps: 270, suiWageBaseCents: 900000 })).statusCode).toBe(200);

    // A therapist on the team: hourly plus 40% commission, tips passed on.
    const jordan = (await t.req("POST", "/payroll/people", employee({ userId: t.staffId, commissionBps: 4000 }))).json().id as string;
    // A contractor paid per service (no withholding, any state).
    const sam = (await t.req("POST", "/payroll/people", { kind: "contractor", name: "Sam Ortiz", tin: "98-7654321", workState: "CA", perServiceCents: 4500 })).json().id as string;
    // An employee in a state that isn't ready blocks the run, until they leave.
    const casey = (await t.req("POST", "/payroll/people", employee({ name: "Casey Fox", tin: "234-56-7890", workState: "PA" }))).json().id as string;

    // Jordan checks out a $100 massage with a $20 tip.
    const sale = await t.staffReq("POST", "/sales", {
      lines: [{ kind: "service", name: "60-minute massage", unitCents: 10000, quantity: 1, taxable: false, serviceId: t.svc }],
      payments: [{ method: "cash", amountCents: 12000 }],
      tipCents: 2000,
    });
    expect(sale.statusCode).toBe(201);

    const blocked = await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2026-12-18" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().message).toMatch(/work in PA/);
    expect((await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2027-01-08" })).json().message).toMatch(/2027 federal tax tables/);
    await t.req("PUT", `/payroll/people/${casey}`, employee({ name: "Casey Fox", tin: "", workState: "PA", hireDate: "2020-01-01", endDate: "2020-06-30" }));
    // The business approves the year's tax tables before its first run.
    const unapproved = (await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2026-12-18" })).json();
    expect(unapproved.error).toBe("payroll_tax_tables");
    expect(unapproved.message).toMatch(/Approve the tax tables first: Federal 2026\./);
    expect((await t.req("POST", "/payroll/tax-tables/US-2026/approve", { revision: 1 })).statusCode).toBe(200);

    const runId = (await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2026-12-18" })).json().id as string;
    let run = (await t.req("GET", `/payroll/runs/${runId}`)).json();
    expect(run.lines.map((l: { name: string }) => l.name)).toEqual(["Jordan Lee", "Sam Ortiz"]);
    const j = run.lines.find((l: { personId: string }) => l.personId === jordan);
    expect(j.work).toMatchObject({ services: 1, serviceSalesCents: 10000, tipsCents: 2000 });
    expect(j.check.commissionCents).toBe(4000);

    // 72 hours at $25 + $40 commission + $20 tips = $1,860 every 2 weeks, single:
    // 48,360 − 8,600 = 39,760 → 1,240 + 12% × 19,860 = 3,623.20 ÷ 26 = 139.35
    run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${jordan}`, { ...j.work, hours: 72, overtimeHours: 0, bonusCents: 0 })).json();
    const jc = run.lines.find((l: { personId: string }) => l.personId === jordan).check;
    expect(jc.grossCents).toBe(186000);
    expect(jc.federalIncomeTaxCents).toBe(13935);
    expect(jc.socialSecurityCents).toBe(11532);
    expect(jc.medicareCents).toBe(2697);
    expect(jc.netCents).toBe(186000 - 13935 - 11532 - 2697);
    expect(jc.employer.suiCents).toBe(5022); // 2.7% of $1,860
    const s = run.lines.find((l: { personId: string }) => l.personId === sam);
    run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${sam}`, { ...s.work, services: 3 })).json();
    expect(run.lines.find((l: { personId: string }) => l.personId === sam).check).toMatchObject({ grossCents: 13500, netCents: 13500, federalIncomeTaxCents: 0 });
    expect(run.totals.federalDepositCents).toBe(13935 + 2 * (11532 + 2697));

    const approved = (await t.req("POST", `/payroll/runs/${runId}/approve`)).json();
    expect(approved.status).toBe("approved");
    expect((await t.req("PUT", `/payroll/runs/${runId}/lines/${sam}`, { ...s.work, services: 4 })).statusCode).toBe(409);
    const expenses = (await db.query("SELECT category, amount_cents FROM expenses WHERE pay_run_id = $1 AND deleted_at IS NULL ORDER BY category", [runId])).rows;
    expect(expenses).toEqual([
      { category: "contract_labor", amount_cents: 13500 },
      { category: "taxes", amount_cents: jc.employer.totalCents },
      { category: "wages", amount_cents: 186000 },
    ]);

    // The next run counts this one's wages toward the year.
    const next = (await t.req("POST", "/payroll/runs", { periodStart: day, periodEnd: day, payDate: "2026-12-31" })).json().id as string;
    await t.req("PUT", `/payroll/runs/${next}/lines/${jordan}`, { hours: 10, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 });
    await db.query("UPDATE payroll_state_accounts SET sui_wage_base_cents = 190000 WHERE business_id = $1", [t.businessId]);
    const n2 = (await t.req("PUT", `/payroll/runs/${next}/lines/${jordan}`, { hours: 10, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    expect(n2.lines.find((l: { personId: string }) => l.personId === jordan).check.suiWagesCents).toBe(190000 - 186000);
    expect((await t.req("DELETE", `/payroll/runs/${next}`)).statusCode).toBe(200);

    expect((await t.req("POST", `/payroll/runs/${runId}/void`)).statusCode).toBe(200);
    expect((await db.query("SELECT 1 FROM expenses WHERE pay_run_id = $1 AND deleted_at IS NULL", [runId])).rowCount).toBe(0);
    expect((await t.req("DELETE", `/payroll/runs/${runId}`)).statusCode).toBe(409);
    const list = (await t.req("GET", "/payroll")).json();
    expect(list.runs.map((r: { status: string }) => r.status)).toEqual(["void"]);
    expect(list.people.find((p: { id: string }) => p.id === casey).active).toBe(false);
  });
  it("withholds state income tax from the employee's state form, kept encrypted", async () => {
    const t = await setup();
    await t.req("PUT", "/payroll/settings", { ...settings, payFrequency: "weekly" });
    const nc4 = { onFile: true, status: "single", allowances: 2, allowances2: 0, allowanceCents: 0, percentBps: 0, extraCents: 0, exempt: false };
    expect((await t.req("POST", "/payroll/people", employee({ workState: "NC", stateW4: { ...nc4, status: "nope" } }))).json().message).toMatch(/filing status from their NC-4/);
    const id = (await t.req("POST", "/payroll/people", employee({ workState: "NC", hourlyCents: 1125, stateW4: nc4 }))).json().id as string;
    const row = (await db.query("SELECT state_w4_enc FROM payroll_people WHERE id = $1", [id])).rows[0];
    expect(row.state_w4_enc).not.toContain("single");
    expect(JSON.parse(crypto.decrypt(row.state_w4_enc))).toMatchObject({ status: "single", allowances: 2 });
    expect((await t.req("GET", `/payroll/people/${id}`)).json().stateW4).toMatchObject({ onFile: true, allowances: 2 });

    expect((await t.req("POST", "/payroll/runs", { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" })).json().message).toMatch(/Federal 2026, North Carolina 2026/);
    for (const id of ["US-2026", "NC-2026"]) await t.req("POST", `/payroll/tax-tables/${id}/approve`, { revision: 1 });
    const runId = (await t.req("POST", "/payroll/runs", { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" })).json().id as string;
    const run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${id}`, { hours: 40, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    // NC-30's example: $450 a week, single, 2 allowances → $4.
    const c = run.lines.find((l: { personId: string }) => l.personId === id).check;
    expect(c.grossCents).toBe(45000);
    expect(c.stateIncomeTaxCents).toBe(400);

    // Georgia pay dates before May 11, 2026 are refused with a plain reason.
    await t.req("POST", "/payroll/people", employee({ name: "Avery Moss", tin: "234-56-7890", workState: "GA" }));
    expect((await t.req("POST", "/payroll/runs", { periodStart: "2026-04-20", periodEnd: "2026-04-26", payDate: "2026-05-01" })).json().message).toMatch(/May 11, 2026/);
  });
  it("New York: city tax, disability and paid family leave come out of pay as their own lines", async () => {
    const t = await setup();
    await t.req("PUT", "/payroll/settings", { ...settings, payFrequency: "weekly" });
    const it2104 = { onFile: true, status: "single", allowances: 3, allowances2: 3, allowanceCents: 0, percentBps: 0, extraCents: 0, exempt: false, locality: "nyc", localExtraCents: 0 };
    expect((await t.req("POST", "/payroll/people", employee({ workState: "NY", stateW4: { ...it2104, locality: "albany" } }))).statusCode).toBe(400);
    const id = (await t.req("POST", "/payroll/people", employee({ workState: "NY", hourlyCents: 1000, stateW4: it2104 }))).json().id as string;
    expect(JSON.parse(crypto.decrypt((await db.query("SELECT state_w4_enc FROM payroll_people WHERE id = $1", [id])).rows[0].state_w4_enc))).toMatchObject({ locality: "nyc" });
    for (const tid of ["US-2026", "NY-2026"]) await t.req("POST", `/payroll/tax-tables/${tid}/approve`, { revision: 1 });
    const runId = (await t.req("POST", "/payroll/runs", { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" })).json().id as string;
    const run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${id}`, { hours: 40, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    const c = run.lines.find((l: { personId: string }) => l.personId === id).check;
    // NYS-50-T examples: $400 a week, single, 3 allowances → $8.01 state, $6.11 New York City.
    expect(c.stateIncomeTaxCents).toBe(801);
    expect(c.stateDeductions).toEqual([
      { label: "New York City income tax", cents: 611 },
      { label: "New York disability (DBL)", cents: 60 },
      { label: "New York paid family leave", cents: 173 },
    ]);
    const fedTaxes = c.federalIncomeTaxCents + c.socialSecurityCents + c.medicareCents;
    expect(c.netCents).toBe(40000 - fedTaxes - 801 - 611 - 60 - 173);
    expect(run.totals.withheldCents).toBe(fedTaxes + 801 + 611 + 60 + 173);
  });
  it("New Jersey insurance comes out of pay; a Michigan city worker is stopped with a plain reason", async () => {
    const t = await setup();
    await t.req("PUT", "/payroll/settings", { ...settings, payFrequency: "weekly" });
    const form = { onFile: true, status: "single", allowances: 2, allowances2: 0, allowanceCents: 0, percentBps: 0, extraCents: 0, exempt: false, locality: "", localExtraCents: 0, rateTable: "" };
    const nj = (await t.req("POST", "/payroll/people", employee({ workState: "NJ", hourlyCents: 2500, stateW4: form }))).json().id as string;
    for (const tid of ["US-2026", "NJ-2026", "MI-2026"]) await t.req("POST", `/payroll/tax-tables/${tid}/approve`, { revision: 1 });
    const runId = (await t.req("POST", "/payroll/runs", { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" })).json().id as string;
    const run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${nj}`, { hours: 40, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    const c = run.lines.find((l: { personId: string }) => l.personId === nj).check;
    // $1,000 a week, Rate A, 2 allowances → $27.04 (worked from the NJ rate tables).
    expect(c.stateIncomeTaxCents).toBe(2704);
    expect(c.stateDeductions).toEqual([
      { label: "New Jersey UI/WF/SWF", cents: 425 },
      { label: "New Jersey disability (DI)", cents: 190 },
      { label: "New Jersey family leave (FLI)", cents: 230 },
    ]);

    await t.req("POST", "/payroll/people", employee({ name: "Avery Moss", tin: "234-56-7890", workState: "MI", hourlyCents: 2000, stateW4: { ...form, onFile: false, locality: "city" } }));
    const blocked = await t.req("POST", "/payroll/runs", { periodStart: "2026-12-14", periodEnd: "2026-12-20", payDate: "2026-12-24" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().message).toMatch(/Michigan city income tax/);
  });
  it("tax tables: the owner or their accountant reviews and approves each version; examples rerun live", async () => {
    const t = await setup();
    const acct = await signUp(app);
    const acctId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: acct.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [t.businessId, acctId]);
    const acctReq = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url: `/api/businesses/${t.businessId}${url}`, headers: method === "GET" ? { cookie: acct.cookie } : { ...H, cookie: acct.cookie }, ...(payload ? { payload } : {}) });

    await t.req("POST", "/payroll/people", employee({ workState: "IL" }));
    expect((await t.staffReq("GET", "/payroll/tax-tables")).statusCode).toBe(403);
    // The accountant can't see the people, only the tax tables.
    expect((await acctReq("GET", "/payroll")).statusCode).toBe(403);
    const list = (await acctReq("GET", "/payroll/tax-tables")).json();
    const needed = list.tables.filter((x: { needed: boolean }) => x.needed).map((x: { id: string }) => x.id);
    expect(needed).toEqual(["US-2026", "IL-2026"]);
    const il = list.tables.find((x: { id: string }) => x.id === "IL-2026");
    expect(il.allMatch).toBe(true);
    expect(il.checks[0]).toMatchObject({ official: true, expectedCents: 3213, gotCents: 3213, matches: true });
    expect(il.url).toMatch(/^https:\/\/tax\.illinois\.gov\//);
    expect(il.approval).toBeNull();
    expect(JSON.stringify(list)).not.toMatch(/Jordan|6789/);

    expect(il.closerLook).toBe(false);
    expect(list.tables.find((x: { id: string }) => x.id === "US-2026").closerLook).toBe(true);
    // Keeping last year's Illinois tables for next year (offered from December 1) needs them approved first.
    const now = new Date();
    const offered = (now.getUTCFullYear() === 2026 && now.getUTCMonth() === 11) || now.getUTCFullYear() === 2027;
    expect(list.keep.map((k: { id: string }) => k.id)).toEqual(offered ? ["IL-2027"] : []);
    if (offered) expect((await acctReq("POST", "/payroll/tax-tables/IL-2027/keep")).json().error).toBe("tax_table_not_approved");
    expect((await acctReq("POST", "/payroll/tax-tables/US-2027/keep")).statusCode).toBe(404);
    expect((await acctReq("POST", "/payroll/tax-tables/IL-2026/approve", { revision: 2 })).json().error).toBe("tax_table_changed");
    expect((await acctReq("POST", "/payroll/tax-tables/XX-2026/approve", { revision: 1 })).statusCode).toBe(404);
    expect((await acctReq("POST", "/payroll/tax-tables/IL-2026/approve", { revision: 1 })).statusCode).toBe(200);
    const after = (await t.req("GET", "/payroll/tax-tables")).json().tables.find((x: { id: string }) => x.id === "IL-2026");
    expect(after.approval).toMatchObject({ revision: 1, current: true, role: "bookkeeper", byYou: false });
    if (offered) {
      expect((await acctReq("POST", "/payroll/tax-tables/IL-2027/keep")).statusCode).toBe(200);
      const kept = (await t.req("GET", "/payroll/tax-tables")).json().keep[0];
      expect(kept).toMatchObject({ id: "IL-2027", fromId: "IL-2026", kept: true, keptBy: { role: "bookkeeper", byYou: false } });
      expect((await db.query("SELECT revision, carried_from FROM payroll_tax_approvals WHERE business_id = $1 AND table_id = 'IL-2027'", [t.businessId])).rows[0]).toEqual({ revision: 0, carried_from: "IL-2026" });
    }
    const audit = (await db.query("SELECT action, resource_id, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'payroll.tax%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(["payroll.tax_tables_view", "payroll.tax_table_approve", "payroll.tax_tables_view", ...(offered ? ["payroll.tax_table_keep", "payroll.tax_tables_view"] : [])]);
    expect(audit[1]).toMatchObject({ resource_id: "IL-2026", metadata: { revision: 1 } });
  });
  it("a sole owner can use their Social Security number to pay contractors; employees need an EIN", async () => {
    const t = await setup();
    const owner = { ...settings, legalName: "Pat Example DBA Healing Hands", taxIdKind: "ssn" };
    expect((await t.req("PUT", "/payroll/settings", { ...owner, ein: "12-3456789" })).json().message).toMatch(/That looks like an EIN/);
    expect((await t.req("PUT", "/payroll/settings", { ...owner, ein: "000-12-3456" })).json().message).toMatch(/Social Security number/);
    expect((await t.req("PUT", "/payroll/settings", { ...owner, ein: "345-67-8901" })).statusCode).toBe(200);
    const row = (await db.query("SELECT ein_enc, tax_id_kind FROM payroll_settings WHERE business_id = $1", [t.businessId])).rows[0];
    expect(row.tax_id_kind).toBe("ssn");
    expect(row.ein_enc).not.toContain("345678901");
    expect(crypto.decrypt(row.ein_enc)).toBe("345678901");
    const view = await t.req("GET", "/payroll");
    expect(view.body).not.toContain("345678901");
    expect(view.body).not.toContain("345-67-8901");
    expect(view.json().settings).toMatchObject({ taxIdKind: "ssn", ein: "", taxIdMasked: "•••-••-8901" });
    // Saving again without the number keeps it.
    expect((await t.req("PUT", "/payroll/settings", { ...owner, ein: "" })).statusCode).toBe(200);
    expect(crypto.decrypt((await db.query("SELECT ein_enc FROM payroll_settings WHERE business_id = $1", [t.businessId])).rows[0].ein_enc)).toBe("345678901");

    await t.req("POST", "/payroll/tax-tables/US-2026/approve", { revision: 1 });
    const sam = (await t.req("POST", "/payroll/people", { kind: "contractor", name: "Sam Ortiz", tin: "98-7654321", workState: "TX", perServiceCents: 4500 })).json().id as string;
    expect(sam).toBeTruthy();
    expect((await t.req("POST", "/payroll/runs", { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" })).statusCode).toBe(201);
    await t.req("POST", "/payroll/people", employee({ name: "Avery Moss", tin: "234-56-7890" }));
    const blocked = (await t.req("POST", "/payroll/runs", { periodStart: "2026-12-14", periodEnd: "2026-12-20", payDate: "2026-12-24" })).json();
    expect(blocked.error).toBe("payroll_needs_ein");
    // Switching to an EIN shows it in full.
    expect((await t.req("PUT", "/payroll/settings", { ...settings, taxIdKind: "ein" })).statusCode).toBe(200);
    expect((await t.req("GET", "/payroll")).json().settings).toMatchObject({ taxIdKind: "ein", ein: "12-3456789", taxIdMasked: "" });
  });
  it("the business's own rates: a state income rate makes payroll possible in a state the app doesn't calculate, and city taxes go on people picked", async () => {
    const t = await setup();
    const acct = await signUp(app);
    const acctId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: acct.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'bookkeeper')", [t.businessId, acctId]);
    const acctReq = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
      app.inject({ method, url: `/api/businesses/${t.businessId}${url}`, headers: method === "GET" ? { cookie: acct.cookie } : { ...H, cookie: acct.cookie }, ...(payload ? { payload } : {}) });
    await t.req("PUT", "/payroll/settings", settings);
    await t.req("POST", "/payroll/tax-tables/US-2026/approve", { revision: 1 });
    const casey = (await t.req("POST", "/payroll/people", employee({ name: "Casey Fox", workState: "PA", hourlyCents: 2000 }))).json().id as string;
    const runBody = { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" };
    const blocked = await t.req("POST", "/payroll/runs", runBody);
    expect(blocked.json().message).toMatch(/Your own rates/);

    // Staff can't see or change rates; the owner's accountant can.
    expect((await t.staffReq("GET", "/payroll/own-rates")).statusCode).toBe(403);
    expect((await t.staffReq("POST", "/payroll/own-rates", { state: "PA", kind: "income", ratePpm: 30700 })).statusCode).toBe(403);
    const view = (await acctReq("GET", "/payroll/own-rates")).json();
    expect(view.rates).toEqual([]);
    expect(view.workStates).toEqual(["PA"]);
    expect(view.states.find((s: { code: string }) => s.code === "PA").ready).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/Casey|6789/);

    expect((await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "income", ratePpm: 300000 })).statusCode).toBe(400);
    const pa = (await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "income", label: "ignored", ratePpm: 30700 })).json().id as string;
    expect((await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "income", ratePpm: 30000 })).json().message).toMatch(/already an income tax rate/);
    expect((await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "other", label: "", ratePpm: 37400 })).json().message).toMatch(/what it's called/);
    const phl = (await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "other", label: "Philadelphia wage tax", ratePpm: 37400, everyone: false })).json().id as string;
    const lst = (await acctReq("POST", "/payroll/own-rates", { state: "PA", kind: "other", label: "Local services tax", ratePpm: 10000, wageBaseCents: 500000, everyone: true })).json().id as string;
    const rates = (await t.req("GET", "/payroll/own-rates")).json().rates;
    expect(rates.find((r: { id: string }) => r.id === pa)).toMatchObject({ label: "Pennsylvania income tax", everyone: true });

    // Picks only take this business's rates for the person's state.
    expect((await t.req("PUT", `/payroll/people/${casey}`, employee({ name: "Casey Fox", tin: "", workState: "PA", hourlyCents: 2000, stateW4: { onFile: false, ownTaxes: [lst] } }))).statusCode).toBe(400);
    expect(
      (await t.req("PUT", `/payroll/people/${casey}`, employee({ name: "Casey Fox", tin: "", workState: "PA", hourlyCents: 2000, stateW4: { onFile: false, ownTaxes: [phl], ownExtraCents: 500 } }))).statusCode,
    ).toBe(200);
    expect((await t.req("GET", "/payroll")).json().people[0].ready).toBe(true);

    // PA needs no tax table approval: the business's own rate is used.
    const runId = (await t.req("POST", "/payroll/runs", runBody)).json().id as string;
    const run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${casey}`, { hours: 40, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    const c = run.lines[0].check;
    // $800: 3.07% is $24.56, plus $5 extra; Philadelphia 3.74% is $29.92; local services 1% is $8.00.
    expect(c.grossCents).toBe(80000);
    expect(c.stateIncomeTaxCents).toBe(2956);
    expect(c.stateDeductions).toEqual([
      { label: "Local services tax", cents: 800 },
      { label: "Philadelphia wage tax", cents: 2992 },
    ]);

    // Changing and removing rates.
    expect((await acctReq("PUT", `/payroll/own-rates/${pa}`, { state: "PA", kind: "income", ratePpm: 31000 })).statusCode).toBe(200);
    expect((await acctReq("PUT", `/payroll/own-rates/00000000-0000-4000-8000-000000000000`, { state: "PA", kind: "income", ratePpm: 31000 })).statusCode).toBe(404);
    expect((await acctReq("DELETE", `/payroll/own-rates/${pa}`)).statusCode).toBe(200);
    expect((await t.req("PUT", `/payroll/runs/${runId}/lines/${casey}`, { hours: 40, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).statusCode).toBe(409);

    // Another business's rates are out of reach.
    const other = await setup();
    expect((await other.req("DELETE", `/payroll/own-rates/${phl}`)).statusCode).toBe(404);

    const audit = (await db.query("SELECT action, resource_id, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'payroll.own_rate%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual([
      "payroll.own_rates_view", "payroll.own_rate_create", "payroll.own_rate_create", "payroll.own_rate_create", "payroll.own_rates_view", "payroll.own_rate_update", "payroll.own_rate_delete",
    ]);
    expect(audit[1]).toMatchObject({ resource_id: pa, metadata: { state: "PA", kind: "income" } });
  });

  it("the business's own income rate replaces the app's calculation in a state it calculates, and needs no tax table approval there", async () => {
    const t = await setup();
    await t.req("PUT", "/payroll/settings", settings);
    await t.req("POST", "/payroll/tax-tables/US-2026/approve", { revision: 1 });
    const kim = (await t.req("POST", "/payroll/people", employee({ name: "Kim Park", workState: "IL", hourlyCents: 2500 }))).json().id as string;
    const runBody = { periodStart: "2026-12-07", periodEnd: "2026-12-13", payDate: "2026-12-18" };
    expect((await t.req("POST", "/payroll/runs", runBody)).json().error).toBe("payroll_tax_tables");
    await t.req("POST", "/payroll/own-rates", { state: "IL", kind: "income", ratePpm: 50000 });
    expect((await t.req("GET", "/payroll/tax-tables")).json().tables.filter((x: { needed: boolean }) => x.needed).map((x: { id: string }) => x.id)).toEqual(["US-2026"]);
    const runId = (await t.req("POST", "/payroll/runs", runBody)).json().id as string;
    const run = (await t.req("PUT", `/payroll/runs/${runId}/lines/${kim}`, { hours: 10, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 })).json();
    // $250 at 5% is $12.50.
    expect(run.lines[0].check.stateIncomeTaxCents).toBe(1250);
  });
});
