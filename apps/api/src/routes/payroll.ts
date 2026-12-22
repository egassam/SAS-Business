import { clockHours } from "./time-clock.js";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  DEFAULT_W4,
  FILING_STATUSES,
  PAYROLL_STATE_CODES,
  PAYROLL_STATES,
  PAYROLL_YEARS,
  PAY_FREQUENCIES,
  earnings,
  federalYear,
  maskSsn,
  normalizeEin,
  normalizeSsn,
  paycheck,
  payrollReadyProblem,
  NO_STATE_W4,
  numbersYearFor,
  ownStateDateProblem,
  stateDetailsProblem,
  stateReadyFor,
  withholdingWithOwnRates,
  type StateW4,
  type StateDeduction,
  stateDeductionsTotal,
  w4Problem,
  type FederalW4,
  type PayFrequency,
  type PayKind,
  type Paycheck,
  type PayWork,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { syncExpense } from "../ledger.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { inTransaction } from "./scheduling.js";
import { ownRates, requireTaxApproval, taxApprovals } from "./payroll-taxes.js";

type Q = Pick<Db, "query"> | PoolClient;

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const cents = z.number().int().min(0).max(100_000_000_00);
const stateCode = z.enum(PAYROLL_STATE_CODES as [string, ...string[]]);

const w4Schema = z
  .object({
    form: z.enum(["2020", "2019"]),
    filingStatus: z.enum(FILING_STATUSES),
    multipleJobs: z.boolean(),
    dependentsCents: cents,
    otherIncomeCents: cents,
    deductionsCents: cents,
    extraCents: cents,
    allowances: z.number().int().min(0).max(99),
    exempt: z.boolean(),
  })
  .superRefine((w, ctx) => {
    const p = w4Problem(w);
    if (p) ctx.addIssue({ code: "custom", message: p });
  });

const stateW4Schema = z.object({
  onFile: z.boolean(),
  status: z.string().max(20).default(""),
  allowances: z.number().int().min(0).max(99).default(0),
  allowances2: z.number().int().min(0).max(99).default(0),
  allowances3: z.number().int().min(0).max(99).default(0),
  allowances4: z.number().int().min(0).max(99).default(0),
  allowanceCents: cents.default(0),
  percentBps: z.number().int().min(0).max(10_000).default(0),
  extraCents: cents.default(0),
  exempt: z.boolean().default(false),
  /** Checked against the state's list of places by stateW4Problem. */
  locality: z.string().max(20).regex(/^[a-z0-9_]*$/).default(""),
  localExtraCents: cents.default(0),
  rateTable: z.enum(["", "A", "B", "C", "D", "E"]).default(""),
  /** The business's own rates picked for this person (checked against the business's rates by stateDetailsProblem). */
  ownTaxes: z.array(z.uuid()).max(50).default([]),
  ownExtraCents: cents.default(0),
  ownExempt: z.boolean().default(false),
});

export const personBody = z.object({
  kind: z.enum(["employee", "contractor"]),
  name: z.string().trim().min(1, "Enter their legal name.").max(120),
  email: z.union([z.literal(""), z.email().max(254)]).default(""),
  address: z.string().trim().max(300).default(""),
  /** Social Security number (or ITIN, or an EIN for a contractor's business). Leave empty to keep the one on file. */
  tin: z.string().trim().max(20).default(""),
  workState: stateCode,
  userId: z.uuid().nullable().default(null),
  hourlyCents: cents.default(0),
  salaryCents: cents.default(0),
  perServiceCents: cents.default(0),
  commissionBps: z.number().int().min(0).max(10_000).default(0),
  tipsThroughPayroll: z.boolean().default(true),
  w4: w4Schema.optional(),
  stateW4: stateW4Schema.optional(),
  hireDate: day.nullable().default(null),
  endDate: day.nullable().default(null),
});

export type PayrollPersonInput = z.infer<typeof personBody>;

const workBody = z.object({
  hours: z.number().min(0).max(744).multipleOf(0.01),
  overtimeHours: z.number().min(0).max(744).multipleOf(0.01),
  services: z.number().int().min(0).max(10_000),
  serviceSalesCents: cents,
  tipsCents: cents,
  bonusCents: cents,
});

/** Adds someone to payroll (or changes them), with every check. Also used by HR when a packet is approved. */
export async function savePayrollPerson(db: Q, crypto: FieldCrypto, businessId: string, b: PayrollPersonInput, existing?: { id: string }): Promise<string> {
  let tin: string | null = null;
  if (b.tin) {
    tin = normalizeSsn(b.tin) ?? (b.kind === "contractor" ? normalizeEin(b.tin)?.replace("-", "") ?? null : null);
    if (!tin) throw new HttpError(400, "invalid_input", b.kind === "contractor" ? "Enter their 9-digit Social Security number or their business's EIN." : "Enter their 9-digit Social Security number, like 123-45-6789.");
  } else if (!existing && b.kind === "employee") {
    throw new HttpError(400, "invalid_input", "Enter their Social Security number. It's needed for their W-2.");
  }
  if (b.userId) {
    const ok = (await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2", [businessId, b.userId])).rowCount;
    if (!ok) throw new HttpError(400, "invalid_input", "Choose someone on your team.");
  }
  if (b.endDate && b.hireDate && b.endDate < b.hireDate) throw new HttpError(400, "invalid_input", "The last day can't be before the first day.");
  const stateW4 = b.kind === "employee" ? (b.stateW4 ?? NO_STATE_W4) : null;
  const stateProblem = stateW4 && stateDetailsProblem(b.workState, stateW4, await ownRates(db, businessId));
  if (stateProblem) throw new HttpError(400, "invalid_input", stateProblem);
  const values = [
    b.kind, crypto.encrypt(b.name), b.email ? crypto.encrypt(b.email) : null, b.address ? crypto.encrypt(b.address) : null, b.workState, b.userId,
    b.hourlyCents, b.salaryCents, b.perServiceCents, b.commissionBps, b.tipsThroughPayroll, b.kind === "employee" ? crypto.encrypt(JSON.stringify(b.w4 ?? DEFAULT_W4)) : null,
    b.hireDate, b.endDate, stateW4 ? crypto.encrypt(JSON.stringify(stateW4)) : null,
  ];
  try {
    if (existing) {
      await db.query(
        `UPDATE payroll_people SET kind = $2, name_enc = $3, email_enc = $4, address_enc = $5, work_state = $6, user_id = $7, hourly_cents = $8, salary_cents = $9,
           per_service_cents = $10, commission_bps = $11, tips_through_payroll = $12, w4_enc = $13, hire_date = $14, end_date = $15, state_w4_enc = $16
           ${tin ? ", tin_enc = $17, tin_last4_enc = $18" : ""} WHERE id = $1`,
        [existing.id, ...values, ...(tin ? [crypto.encrypt(tin), crypto.encrypt(tin.slice(-4))] : [])],
      );
      return existing.id;
    }
    return (
      await db.query<{ id: string }>(
        `INSERT INTO payroll_people (business_id, kind, name_enc, email_enc, address_enc, work_state, user_id, hourly_cents, salary_cents, per_service_cents, commission_bps,
           tips_through_payroll, w4_enc, hire_date, end_date, state_w4_enc, tin_enc, tin_last4_enc) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [businessId, ...values, tin ? crypto.encrypt(tin) : null, tin ? crypto.encrypt(tin.slice(-4)) : null],
      )
    ).rows[0]!.id;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "duplicate", "That team member is already in payroll.");
    throw err;
  }
}


interface PersonRow {
  id: string;
  kind: PayKind;
  name_enc: string;
  user_id: string | null;
  work_state: string;
  hourly_cents: number;
  salary_cents: number;
  per_service_cents: number;
  commission_bps: number;
  tips_through_payroll: boolean;
  w4_enc: string | null;
  state_w4_enc: string | null;
  tin_last4_enc: string | null;
  hire_date: string | null;
  end_date: string | null;
}

interface RunRow {
  id: string;
  business_id: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  frequency: PayFrequency;
  status: "draft" | "approved" | "void";
}

export async function registerPayroll(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = (req: Parameters<typeof requireMembership>[1], businessId: string) => requireMembership(db, req, businessId, "payroll:manage");
  const dec = (v: string | null | undefined) => (v ? crypto.decrypt(v) : "");
  const stateW4Of = (p: PersonRow): StateW4 => (p.state_w4_enc ? { ...NO_STATE_W4, ...(JSON.parse(crypto.decrypt(p.state_w4_enc)) as Partial<StateW4>) } : NO_STATE_W4);
  const w4Of = (p: PersonRow): FederalW4 => (p.w4_enc ? { ...DEFAULT_W4, ...(JSON.parse(crypto.decrypt(p.w4_enc)) as Partial<FederalW4>) } : DEFAULT_W4);

  async function settingsOf(q: Q, businessId: string) {
    const s = (await q.query("SELECT * FROM payroll_settings WHERE business_id = $1", [businessId])).rows[0];
    return {
      legalName: dec(s?.legal_name_enc),
      taxIdKind: (s?.tax_id_kind ?? "ein") as "ein" | "ssn",
      // An EIN is shown in full; the owner's Social Security number is never sent back, only masked.
      ein: s?.tax_id_kind === "ssn" ? "" : dec(s?.ein_enc),
      taxIdMasked: s?.tax_id_kind === "ssn" && s?.ein_enc ? maskSsn(dec(s.ein_enc)) : "",
      address: dec(s?.address_enc),
      payFrequency: (s?.pay_frequency ?? "biweekly") as PayFrequency,
      depositSchedule: (s?.deposit_schedule ?? "monthly") as "monthly" | "semiweekly",
      saved: !!s,
    };
  }
  async function stateAccounts(q: Q, businessId: string) {
    return (await q.query("SELECT * FROM payroll_state_accounts WHERE business_id = $1 ORDER BY state", [businessId])).rows.map((r) => ({
      state: r.state as string,
      withholdingAccount: dec(r.withholding_account_enc),
      unemploymentAccount: dec(r.unemployment_account_enc),
      suiRateBps: r.sui_rate_bps as number,
      suiWageBaseCents: r.sui_wage_base_cents as number,
    }));
  }
  async function person(q: Q, businessId: string, id: string): Promise<PersonRow> {
    const p = (await q.query<PersonRow>("SELECT * FROM payroll_people WHERE id = $1 AND business_id = $2", [id, businessId])).rows[0];
    if (!p) throw new HttpError(404, "not_found");
    return p;
  }
  async function run(q: Q, businessId: string, id: string): Promise<RunRow> {
    const r = (await q.query<RunRow>("SELECT * FROM pay_runs WHERE id = $1 AND business_id = $2", [id, businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    return r;
  }

  /** Visits, service sales and tips for someone who uses the app, from checkouts in the period. */
  async function workFromSales(q: Q, businessId: string, userId: string | null, from: string, to: string): Promise<Pick<PayWork, "services" | "serviceSalesCents" | "tipsCents">> {
    if (!userId) return { services: 0, serviceSalesCents: 0, tipsCents: 0 };
    const where = `s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3 AND COALESCE(a.staff_user_id, s.created_by) = $4`;
    const lines = (
      await q.query<{ n: string; v: string }>(
        `SELECT COALESCE(SUM(l.quantity), 0) AS n, COALESCE(SUM(l.unit_cents * l.quantity - l.discount_cents), 0) AS v
           FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN appointments a ON a.id = s.appointment_id
          WHERE l.kind = 'service' AND ${where}`,
        [businessId, from, to, userId],
      )
    ).rows[0]!;
    const tips = (await q.query<{ t: string }>(`SELECT COALESCE(SUM(s.tip_cents), 0) AS t FROM sales s LEFT JOIN appointments a ON a.id = s.appointment_id WHERE ${where}`, [businessId, from, to, userId])).rows[0]!;
    return { services: Number(lines.n), serviceSalesCents: Number(lines.v), tipsCents: Number(tips.t) };
  }

  /** Works out one person's paycheck for a run. */
  async function compute(q: Q, r: RunRow, p: PersonRow, work: PayWork): Promise<Paycheck> {
    const fy = federalYear(Number(r.pay_date.slice(0, 4)));
    if (!fy) throw new HttpError(409, "payroll_not_ready", payrollReadyProblem(r.pay_date, [], () => true)!);
    const ytd = Number(
      (
        await q.query<{ t: string }>(
          `SELECT COALESCE(SUM(l.gross_cents), 0) AS t FROM pay_run_lines l JOIN pay_runs r ON r.id = l.pay_run_id
            WHERE l.person_id = $1 AND r.status = 'approved' AND r.id <> $2 AND left(r.pay_date, 4) = $3 AND r.pay_date <= $4`,
          [p.id, r.id, r.pay_date.slice(0, 4), r.pay_date],
        )
      ).rows[0]!.t,
    );
    const acct = (await q.query("SELECT sui_rate_bps, sui_wage_base_cents FROM payroll_state_accounts WHERE business_id = $1 AND state = $2", [r.business_id, p.work_state])).rows[0];
    const e = earnings({ hourlyCents: p.hourly_cents, salaryCents: p.salary_cents, perServiceCents: p.per_service_cents, commissionBps: p.commission_bps }, { ...work, tipsCents: p.tips_through_payroll ? work.tipsCents : 0 }, r.frequency);
    let state = 0;
    let stateDeductions: StateDeduction[] = [];
    if (p.kind === "employee") {
      const numbersYear = numbersYearFor(p.work_state, Number(r.pay_date.slice(0, 4)), await taxApprovals(q, r.business_id)) ?? undefined;
      const rates = await ownRates(q, r.business_id);
      const st = withholdingWithOwnRates({ code: p.work_state, payDate: r.pay_date, periodStart: r.period_start, numbersYear, frequency: r.frequency, wagesCents: e.grossCents, ytdWagesCents: ytd, federalW4: w4Of(p), stateW4: stateW4Of(p) }, rates);
      if (st === null) throw new HttpError(409, "payroll_not_ready", payrollReadyProblem(r.pay_date, [p.work_state], (c) => stateReadyFor(c, rates))!);
      if (st.problem !== undefined) throw new HttpError(409, "payroll_not_ready", st.problem);
      state = st.cents;
      stateDeductions = st.deductions ?? [];
    }
    return paycheck({
      fy,
      kind: p.kind,
      frequency: r.frequency,
      w4: w4Of(p),
      earnings: e,
      ytdWagesCents: ytd,
      stateIncomeTaxCents: state,
      stateDeductions,
      suiRate: (acct?.sui_rate_bps ?? 0) / 10_000,
      suiWageBaseCents: acct?.sui_wage_base_cents ?? 0,
    });
  }

  async function saveLine(q: Q, r: RunRow, p: PersonRow, work: PayWork) {
    const check = await compute(q, r, p, work);
    await q.query(
      `INSERT INTO pay_run_lines (pay_run_id, person_id, kind, work_state, hours, overtime_hours, services, service_sales_cents, tips_cents, bonus_cents, check_json, gross_cents, net_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (pay_run_id, person_id) DO UPDATE SET kind = $3, work_state = $4, hours = $5, overtime_hours = $6, services = $7, service_sales_cents = $8, tips_cents = $9,
         bonus_cents = $10, check_json = $11, gross_cents = $12, net_cents = $13`,
      [r.id, p.id, p.kind, p.work_state, work.hours, work.overtimeHours, work.services, work.serviceSalesCents, work.tipsCents, work.bonusCents, JSON.stringify(check), check.grossCents, check.netCents],
    );
  }

  async function runView(q: Q, businessId: string, r: RunRow) {
    const lines = (
      await q.query(
        `SELECT l.*, p.name_enc, p.tips_through_payroll, p.hourly_cents, p.salary_cents, p.per_service_cents, p.commission_bps
           FROM pay_run_lines l JOIN payroll_people p ON p.id = l.person_id WHERE l.pay_run_id = $1`,
        [r.id],
      )
    ).rows
      .map((l) => ({
        personId: l.person_id as string,
        name: dec(l.name_enc),
        kind: l.kind as PayKind,
        workState: l.work_state as string,
        rates: { hourlyCents: l.hourly_cents, salaryCents: l.salary_cents, perServiceCents: l.per_service_cents, commissionBps: l.commission_bps },
        tipsThroughPayroll: l.tips_through_payroll as boolean,
        work: { hours: Number(l.hours), overtimeHours: Number(l.overtime_hours), services: l.services, serviceSalesCents: l.service_sales_cents, tipsCents: l.tips_cents, bonusCents: l.bonus_cents },
        check: l.check_json as Paycheck,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const sum = (f: (c: Paycheck) => number) => lines.reduce((t, l) => t + f(l.check), 0);
    return {
      id: r.id,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      payDate: r.pay_date,
      frequency: r.frequency,
      status: r.status,
      lines,
      totals: {
        grossCents: sum((c) => c.grossCents),
        netCents: sum((c) => c.netCents),
        withheldCents: sum((c) => c.federalIncomeTaxCents + c.socialSecurityCents + c.medicareCents + c.additionalMedicareCents + c.stateIncomeTaxCents + stateDeductionsTotal(c.stateDeductions)),
        employerTaxesCents: sum((c) => c.employer.totalCents),
        /** What goes to the IRS for this run: income tax withheld plus both shares of social security and Medicare. */
        federalDepositCents: sum((c) => c.federalIncomeTaxCents + c.socialSecurityCents + c.medicareCents + c.additionalMedicareCents + c.employer.socialSecurityCents + c.employer.medicareCents),
        futaCents: sum((c) => c.employer.futaCents),
        suiCents: sum((c) => c.employer.suiCents),
      },
      business: (await settingsOf(q, businessId)).legalName,
    };
  }

  // ---- Overview ----
  app.get<{ Params: { id: string } }>("/api/businesses/:id/payroll", async (req) => {
    const m = await member(req, req.params.id);
    const rates = await ownRates(db, m.businessId);
    const people = (await db.query<PersonRow>("SELECT * FROM payroll_people WHERE business_id = $1", [m.businessId])).rows
      .map((p) => ({
        id: p.id,
        name: dec(p.name_enc),
        kind: p.kind,
        workState: p.work_state,
        ready: stateReadyFor(p.work_state, rates),
        active: !p.end_date,
        userId: p.user_id,
        tinLast4: dec(p.tin_last4_enc),
        pay: { hourlyCents: p.hourly_cents, salaryCents: p.salary_cents, perServiceCents: p.per_service_cents, commissionBps: p.commission_bps },
      }))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    const runs = (
      await db.query(
        `SELECT r.id, r.period_start, r.period_end, r.pay_date, r.status, COALESCE(SUM(l.gross_cents), 0)::int AS gross, COALESCE(SUM(l.net_cents), 0)::int AS net, COUNT(l.person_id)::int AS people
           FROM pay_runs r LEFT JOIN pay_run_lines l ON l.pay_run_id = r.id WHERE r.business_id = $1 GROUP BY r.id ORDER BY r.pay_date DESC, r.created_at DESC LIMIT 60`,
        [m.businessId],
      )
    ).rows.map((r) => ({ id: r.id, periodStart: r.period_start, periodEnd: r.period_end, payDate: r.pay_date, status: r.status, grossCents: r.gross, netCents: r.net, people: r.people }));
    await recordAudit(db, { action: "payroll.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return {
      settings: await settingsOf(db, m.businessId),
      states: await stateAccounts(db, m.businessId),
      people,
      runs,
      years: PAYROLL_YEARS,
      stateList: PAYROLL_STATES,
      /** States where the business entered its own income tax rate (payroll runs there even if the app doesn't calculate it). */
      ownIncomeStates: [...new Set(rates.filter((x) => x.kind === "income").map((x) => x.state))],
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/payroll/settings", async (req) => {
    const m = await member(req, req.params.id);
    const b = z
      .object({
        legalName: z.string().trim().min(1, "Enter the business's legal name.").max(160),
        taxIdKind: z.enum(["ein", "ssn"]).default("ein"),
        ein: z.string().trim().max(20),
        address: z.string().trim().min(1, "Enter the business's address.").max(300),
        payFrequency: z.enum(PAY_FREQUENCIES),
        depositSchedule: z.enum(["monthly", "semiweekly"]),
      })
      .parse(req.body);
    let taxIdEnc: string;
    if (b.taxIdKind === "ein") {
      const ein = normalizeEin(b.ein);
      if (!ein) throw new HttpError(400, "invalid_input", "Enter the business's 9-digit EIN, like 12-3456789. It's on the IRS letter that assigned it.");
      taxIdEnc = crypto.encrypt(ein);
    } else {
      const current = (await db.query<{ tax_id_kind: string; ein_enc: string | null }>("SELECT tax_id_kind, ein_enc FROM payroll_settings WHERE business_id = $1", [m.businessId])).rows[0];
      if (!b.ein && current?.tax_id_kind === "ssn" && current.ein_enc) {
        taxIdEnc = current.ein_enc; // Left empty: keep the number on file.
      } else {
        if (/^\d{2}-\d{7}$/.test(b.ein)) throw new HttpError(400, "invalid_input", "That looks like an EIN (12-3456789). Choose EIN above, or enter your Social Security number (123-45-6789).");
        const ssn = normalizeSsn(b.ein);
        if (!ssn) throw new HttpError(400, "invalid_input", "Enter your 9-digit Social Security number, like 123-45-6789.");
        taxIdEnc = crypto.encrypt(ssn);
      }
    }
    await db.query(
      `INSERT INTO payroll_settings (business_id, legal_name_enc, ein_enc, tax_id_kind, address_enc, pay_frequency, deposit_schedule) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (business_id) DO UPDATE SET legal_name_enc = $2, ein_enc = $3, tax_id_kind = $4, address_enc = $5, pay_frequency = $6, deposit_schedule = $7, updated_at = now()`,
      [m.businessId, crypto.encrypt(b.legalName), taxIdEnc, b.taxIdKind, crypto.encrypt(b.address), b.payFrequency, b.depositSchedule],
    );
    await recordAudit(db, { action: "payroll.settings", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  app.put<{ Params: { id: string; state: string } }>("/api/businesses/:id/payroll/states/:state", async (req) => {
    const m = await member(req, req.params.id);
    const state = stateCode.parse(req.params.state);
    const b = z
      .object({
        withholdingAccount: z.string().trim().max(40),
        unemploymentAccount: z.string().trim().max(40),
        suiRateBps: z.number().int().min(0).max(2000),
        suiWageBaseCents: cents,
      })
      .parse(req.body);
    await db.query(
      `INSERT INTO payroll_state_accounts (business_id, state, withholding_account_enc, unemployment_account_enc, sui_rate_bps, sui_wage_base_cents) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (business_id, state) DO UPDATE SET withholding_account_enc = $3, unemployment_account_enc = $4, sui_rate_bps = $5, sui_wage_base_cents = $6`,
      [m.businessId, state, b.withholdingAccount ? crypto.encrypt(b.withholdingAccount) : null, b.unemploymentAccount ? crypto.encrypt(b.unemploymentAccount) : null, b.suiRateBps, b.suiWageBaseCents],
    );
    await recordAudit(db, { action: "payroll.state", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { state } });
    return { ok: true };
  });

  // ---- People ----
  const savePerson = (businessId: string, b: PayrollPersonInput, existing?: PersonRow) => savePayrollPerson(db, crypto, businessId, b, existing);

  app.post<{ Params: { id: string } }>("/api/businesses/:id/payroll/people", async (req, reply) => {
    const m = await member(req, req.params.id);
    const id = await savePerson(m.businessId, personBody.parse(req.body));
    await recordAudit(db, { action: "payroll.person_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_person", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.get<{ Params: { id: string; personId: string } }>("/api/businesses/:id/payroll/people/:personId", async (req) => {
    const m = await member(req, req.params.id);
    const p = await person(db, m.businessId, uuidParam(req.params.personId));
    const full = (await db.query("SELECT email_enc, address_enc FROM payroll_people WHERE id = $1", [p.id])).rows[0];
    await recordAudit(db, { action: "payroll.person_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_person", resourceId: p.id, ip: req.ip });
    return {
      id: p.id,
      kind: p.kind,
      name: dec(p.name_enc),
      email: dec(full.email_enc),
      address: dec(full.address_enc),
      // The full number is never sent back; only the last 4 digits, masked.
      tinMasked: p.tin_last4_enc ? maskSsn(`00000${dec(p.tin_last4_enc)}`) : "",
      workState: p.work_state,
      userId: p.user_id,
      hourlyCents: p.hourly_cents,
      salaryCents: p.salary_cents,
      perServiceCents: p.per_service_cents,
      commissionBps: p.commission_bps,
      tipsThroughPayroll: p.tips_through_payroll,
      w4: w4Of(p),
      stateW4: stateW4Of(p),
      hireDate: p.hire_date,
      endDate: p.end_date,
    };
  });

  app.put<{ Params: { id: string; personId: string } }>("/api/businesses/:id/payroll/people/:personId", async (req) => {
    const m = await member(req, req.params.id);
    const p = await person(db, m.businessId, uuidParam(req.params.personId));
    await savePerson(m.businessId, personBody.parse(req.body), p);
    await recordAudit(db, { action: "payroll.person_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_person", resourceId: p.id, ip: req.ip });
    return { ok: true };
  });

  // ---- Pay runs ----
  app.post<{ Params: { id: string } }>("/api/businesses/:id/payroll/runs", async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = z.object({ periodStart: day, periodEnd: day, payDate: day }).parse(req.body);
    if (b.periodEnd < b.periodStart) throw new HttpError(400, "invalid_input", "The pay period ends before it starts.");
    const settings = await settingsOf(db, m.businessId);
    if (!settings.saved) throw new HttpError(409, "payroll_setup", "Fill in your business's payroll details first.");
    const people = (
      await db.query<PersonRow>("SELECT * FROM payroll_people WHERE business_id = $1 AND (hire_date IS NULL OR hire_date <= $3) AND (end_date IS NULL OR end_date >= $2)", [m.businessId, b.periodStart, b.periodEnd])
    ).rows;
    if (!people.length) throw new HttpError(409, "payroll_empty", "Add the people you pay first.");
    if (settings.taxIdKind === "ssn" && people.some((p) => p.kind === "employee")) {
      throw new HttpError(409, "payroll_needs_ein", "Paying employees needs an EIN: the IRS doesn't accept a Social Security number on Form 941 or W-2s. Apply free at irs.gov (it takes about 10 minutes), then enter it under Your business. Contractors can still be paid with your Social Security number.");
    }
    const approvals = await taxApprovals(db, m.businessId);
    const rates = await ownRates(db, m.businessId);
    const payYear = Number(b.payDate.slice(0, 4));
    const problem = payrollReadyProblem(b.payDate, people.filter((p) => p.kind === "employee").map((p) => p.work_state), (c) => stateReadyFor(c, rates), (code, d) =>
      ownStateDateProblem(code, d, rates, numbersYearFor(code, payYear, approvals) ?? undefined),
    );
    if (problem) throw new HttpError(409, "payroll_not_ready", problem);
    await requireTaxApproval(db, m.businessId, b.payDate, people.filter((p) => p.kind === "employee").map((p) => p.work_state));
    const id = await inTransaction(db, async (c) => {
      const r = (
        await c.query<RunRow>("INSERT INTO pay_runs (business_id, period_start, period_end, pay_date, frequency, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *", [
          m.businessId, b.periodStart, b.periodEnd, b.payDate, settings.payFrequency, m.userId,
        ])
      ).rows[0]!;
      for (const p of people) {
        const fromSales = await workFromSales(c, m.businessId, p.user_id, b.periodStart, b.periodEnd);
        // Hours from the time clock, for people paid by the hour; still theirs to change here. Contractors don't get overtime.
        const clock = p.hourly_cents > 0 ? await clockHours(c, m.businessId, p.user_id, b.periodStart, b.periodEnd) : null;
        const hours = !clock ? { hours: 0, overtimeHours: 0 } : p.kind === "contractor" ? { hours: Math.round((clock.hours + clock.overtimeHours) * 100) / 100, overtimeHours: 0 } : clock;
        await saveLine(c, r, p, { ...hours, bonusCents: 0, ...fromSales, tipsCents: p.tips_through_payroll ? fromSales.tipsCents : 0 });
      }
      return r.id;
    });
    await recordAudit(db, { action: "payroll.run_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "pay_run", resourceId: id, ip: req.ip, metadata: { people: people.length } });
    return reply.status(201).send({ id });
  });

  app.get<{ Params: { id: string; runId: string } }>("/api/businesses/:id/payroll/runs/:runId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await run(db, m.businessId, uuidParam(req.params.runId));
    await recordAudit(db, { action: "payroll.run_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "pay_run", resourceId: r.id, ip: req.ip });
    return runView(db, m.businessId, r);
  });

  app.put<{ Params: { id: string; runId: string; personId: string } }>("/api/businesses/:id/payroll/runs/:runId/lines/:personId", async (req) => {
    const m = await member(req, req.params.id);
    const work = workBody.parse(req.body);
    return inTransaction(db, async (c) => {
      const r = (await c.query<RunRow>("SELECT * FROM pay_runs WHERE id = $1 AND business_id = $2 FOR UPDATE", [uuidParam(req.params.runId), m.businessId])).rows[0];
      if (!r) throw new HttpError(404, "not_found");
      if (r.status !== "draft") throw new HttpError(409, "pay_run_locked", "This pay run is already approved. Void it to make changes.");
      const p = await person(c, m.businessId, uuidParam(req.params.personId));
      if (!(await c.query("SELECT 1 FROM pay_run_lines WHERE pay_run_id = $1 AND person_id = $2", [r.id, p.id])).rowCount) throw new HttpError(404, "not_found");
      await saveLine(c, r, p, work);
      return runView(c, m.businessId, r);
    });
  });

  app.post<{ Params: { id: string; runId: string } }>("/api/businesses/:id/payroll/runs/:runId/approve", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.runId);
    const view = await inTransaction(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`payroll:${m.businessId}`]);
      const r = (await c.query<RunRow>("SELECT * FROM pay_runs WHERE id = $1 AND business_id = $2 FOR UPDATE", [id, m.businessId])).rows[0];
      if (!r) throw new HttpError(404, "not_found");
      if (r.status !== "draft") throw new HttpError(409, "pay_run_locked", "This pay run is already approved.");
      // Work everything out again, so year-to-date totals include any run approved since.
      const lines = (await c.query("SELECT * FROM pay_run_lines WHERE pay_run_id = $1", [r.id])).rows;
      if (!lines.some((l) => l.gross_cents > 0)) throw new HttpError(400, "invalid_input", "Nobody is paid anything in this run. Enter hours or pay first.");
      const inRun = (await c.query<{ work_state: string }>("SELECT DISTINCT p.work_state FROM pay_run_lines l JOIN payroll_people p ON p.id = l.person_id WHERE l.pay_run_id = $1 AND p.kind = 'employee'", [r.id])).rows;
      await requireTaxApproval(c, m.businessId, r.pay_date, inRun.map((x) => x.work_state));
      for (const l of lines) {
        const p = await person(c, m.businessId, l.person_id);
        await saveLine(c, r, p, { hours: Number(l.hours), overtimeHours: Number(l.overtime_hours), services: l.services, serviceSalesCents: l.service_sales_cents, tipsCents: l.tips_cents, bonusCents: l.bonus_cents });
      }
      await c.query("UPDATE pay_runs SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [r.id, m.userId]);
      const v = await runView(c, m.businessId, { ...r, status: "approved" });
      // Into Accounting: wages, contract labor and the employer's payroll taxes, on the pay date.
      const wages = v.lines.filter((l) => l.kind === "employee").reduce((t, l) => t + l.check.grossCents, 0);
      const contract = v.lines.filter((l) => l.kind === "contractor").reduce((t, l) => t + l.check.grossCents, 0);
      const note = crypto.encrypt(`Payroll, paid ${r.pay_date}`);
      for (const [category, amount] of [["wages", wages], ["contract_labor", contract], ["taxes", v.totals.employerTaxesCents]] as const) {
        if (amount > 0) {
          const x = await c.query<{ id: string }>("INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, note_enc, created_by, pay_run_id) VALUES ($1,$2,$3,$4,'bank',$5,$6,$7) RETURNING id", [
            m.businessId, r.pay_date, category, amount, note, m.userId, r.id,
          ]);
          await syncExpense(c, crypto, m.businessId, x.rows[0]!.id, m.userId);
        }
      }
      return v;
    });
    await recordAudit(db, { action: "payroll.run_approve", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "pay_run", resourceId: id, ip: req.ip, metadata: { people: view.lines.length } });
    return view;
  });

  app.post<{ Params: { id: string; runId: string } }>("/api/businesses/:id/payroll/runs/:runId/void", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.runId);
    await inTransaction(db, async (c) => {
      const r = (await c.query<RunRow>("SELECT * FROM pay_runs WHERE id = $1 AND business_id = $2 FOR UPDATE", [id, m.businessId])).rows[0];
      if (!r) throw new HttpError(404, "not_found");
      if (r.status !== "approved") throw new HttpError(409, "invalid_state", "Only an approved pay run can be voided. A draft can be deleted.");
      await c.query("UPDATE pay_runs SET status = 'void', voided_at = now() WHERE id = $1", [r.id]);
      const gone = await c.query<{ id: string }>("UPDATE expenses SET deleted_at = now() WHERE pay_run_id = $1 AND deleted_at IS NULL RETURNING id", [r.id]);
      for (const x of gone.rows) await syncExpense(c, crypto, m.businessId, x.id, m.userId);
    });
    await recordAudit(db, { action: "payroll.run_void", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "pay_run", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; runId: string } }>("/api/businesses/:id/payroll/runs/:runId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await run(db, m.businessId, uuidParam(req.params.runId));
    if (r.status !== "draft") throw new HttpError(409, "invalid_state", "An approved pay run can't be deleted. Void it instead.");
    await db.query("DELETE FROM pay_runs WHERE id = $1", [r.id]);
    await recordAudit(db, { action: "payroll.run_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "pay_run", resourceId: r.id, ip: req.ip });
    return { ok: true };
  });
}
