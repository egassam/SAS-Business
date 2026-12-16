import {
  C_CORP_RATE_BPS,
  EST_FILING_STATUSES,
  estDueDates,
  estimateOwner,
  federalTableFor,
  paysSeTax,
  projectYear,
  quarterDueSoon,
  quarterPlan,
  safeHarborYear,
  type EntityType,
  type EstTaxMethod,
  type EstFilingStatus,
  type QuarterPlan,
} from "@sas/core";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";
import { businessOwners, ledgerSettings, taxLinesFor } from "./ledger.js";

type Q = { query: Db["query"] };

/** One person's choices (stored encrypted). Money in cents. */
export interface EstTaxPerson {
  status: EstFilingStatus;
  otherIncome: number;
  otherDeductions: number;
  /** Last year's total federal tax, for the safe harbor (null: not entered). */
  lastYearTax: number | null;
  /** Last year's adjusted gross income (decides 100% or 110%). */
  lastYearIncome: number;
  /** Federal tax withheld this year from a job (counts toward the safe harbor). */
  withholding: number;
}

export const DEFAULT_PERSON: EstTaxPerson = { status: "single", otherIncome: 0, otherDeductions: 0, lastYearTax: null, lastYearIncome: 0, withholding: 0 };

export interface EstTaxSettings {
  saved: boolean;
  createdOn: string | null;
  method: EstTaxMethod;
  stateRateBps: number;
  people: Record<string, EstTaxPerson>;
}

export async function estTaxSettings(db: Q, crypto: FieldCrypto, businessId: string, year: number): Promise<EstTaxSettings> {
  const r = (
    await db.query("SELECT method, state_rate_bps, people_enc, to_char(created_at, 'YYYY-MM-DD') AS created_on FROM est_tax_settings WHERE business_id = $1 AND year = $2", [businessId, year])
  ).rows[0];
  if (!r) return { saved: false, createdOn: null, method: "projection", stateRateBps: 0, people: {} };
  return { saved: true, createdOn: r.created_on, method: r.method, stateRateBps: r.state_rate_bps, people: r.people_enc ? JSON.parse(crypto.decrypt(r.people_enc)) : {} };
}

const todayOf = async (db: Q, businessId: string): Promise<string> =>
  (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS d FROM businesses WHERE id = $1", [businessId])).rows[0]?.d ?? new Date().toISOString().slice(0, 10);

export interface EstTaxPersonResult {
  idx: number;
  name: string;
  shareBps: number;
  choices: EstTaxPerson;
  businessIncome: number;
  seTax: number;
  incomeTax: number;
  /** Federal tax for the year by the projection. */
  projectedTax: number;
  /** Federal tax for the year by the safe harbor (null: last year's tax not entered). */
  safeHarborTax: number | null;
  /** The year's federal amount to pay in four, by the chosen way. */
  annual: number;
  usedMethod: EstTaxMethod;
  stateAnnual: number;
  federal: QuarterPlan[];
  state: QuarterPlan[];
}

export interface EstTaxSummary {
  year: number;
  today: string;
  entityType: EntityType;
  basis: "cash" | "accrual";
  tableYear: number;
  tableExact: boolean;
  tableSource: string;
  settings: EstTaxSettings;
  profitSoFar: number;
  through: string;
  projectedProfit: number;
  days: number;
  daysInYear: number;
  dues: string[];
  /** Partnerships and S-corps need their owners and shares in Books settings first. */
  needsOwners: boolean;
  people: EstTaxPersonResult[];
  payments: Array<{ id: string; quarter: number; ownerIdx: number; kind: "federal" | "state"; paidOn: string; amountCents: number }>;
}

/** Everything the screen shows for one tax year. */
export async function estTaxSummary(db: Q, crypto: FieldCrypto, businessId: string, year: number, today?: string): Promise<EstTaxSummary> {
  const now = today ?? (await todayOf(db, businessId));
  const { entityType } = await ledgerSettings(db, businessId);
  const basis = ((await db.query("SELECT accounting_basis FROM businesses WHERE id = $1", [businessId])).rows[0]?.accounting_basis ?? "cash") as "cash" | "accrual";
  const settings = await estTaxSettings(db, crypto, businessId, year);
  const { table, exact } = federalTableFor(year);
  const corp = entityType === "c_corp";
  const dues = estDueDates(year, corp);

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const through = now < yearEnd ? now : yearEnd;
  const profitSoFar = through < yearStart ? 0 : (await taxLinesFor(db, businessId, yearStart, through, basis)).profitCents;
  const p = projectYear(profitSoFar, year, through < yearStart ? `${year - 1}-12-31` : through);

  const payments = (
    await db.query("SELECT id, quarter, owner_idx, kind, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, amount_cents FROM est_tax_payments WHERE business_id = $1 AND year = $2 AND deleted_at IS NULL ORDER BY paid_on, created_at", [businessId, year])
  ).rows.map((r) => ({ id: r.id as string, quarter: r.quarter as number, ownerIdx: r.owner_idx as number, kind: r.kind as "federal" | "state", paidOn: r.paid_on as string, amountCents: Number(r.amount_cents) }));
  const paidBy = (idx: number, kind: "federal" | "state") => [1, 2, 3, 4].map((q) => payments.filter((x) => x.ownerIdx === idx && x.kind === kind && x.quarter === q).reduce((t, x) => t + x.amountCents, 0));

  const owners = await businessOwners(db, crypto, businessId);
  const sole = entityType === "sole_owner" || entityType === "single_llc";
  const shared = entityType === "partnership" || entityType === "s_corp";
  const needsOwners = shared && owners.length === 0;
  const list = corp ? [{ idx: 0, name: "The business", shareBps: 10000 }] : sole ? [{ idx: 0, name: owners[0]?.name || "You", shareBps: 10000 }] : owners;

  const people: EstTaxPersonResult[] = list.map((o) => {
    const choices = { ...DEFAULT_PERSON, ...(settings.people[String(o.idx)] ?? {}) };
    if (!EST_FILING_STATUSES.includes(choices.status)) choices.status = "single";
    const businessIncome = Math.round((p.projected * o.shareBps) / 10000);
    let est = { seTax: 0, incomeTax: 0, total: 0 };
    if (corp) {
      const t = Math.round((Math.max(0, businessIncome) * C_CORP_RATE_BPS) / 10000);
      est = { seTax: 0, incomeTax: t, total: t };
    } else {
      est = estimateOwner(table, businessIncome, choices, paysSeTax(entityType));
    }
    const safe = choices.lastYearTax === null ? null : Math.max(0, safeHarborYear(choices.lastYearTax, choices.lastYearIncome, choices.status, corp) - (corp ? 0 : choices.withholding));
    const usedMethod: EstTaxMethod = settings.method === "safe_harbor" && safe !== null ? "safe_harbor" : "projection";
    const annual = usedMethod === "safe_harbor" ? safe! : est.total;
    const stateAnnual = Math.round((Math.max(0, businessIncome) * settings.stateRateBps) / 10000);
    return {
      idx: o.idx,
      name: o.name,
      shareBps: o.shareBps,
      choices,
      businessIncome,
      seTax: est.seTax,
      incomeTax: est.incomeTax,
      projectedTax: est.total,
      safeHarborTax: safe,
      annual,
      usedMethod,
      stateAnnual,
      federal: quarterPlan(annual, dues, paidBy(o.idx, "federal")),
      state: quarterPlan(stateAnnual, dues, paidBy(o.idx, "state")),
    };
  });

  return {
    year,
    today: now,
    entityType,
    basis,
    tableYear: table.year,
    tableExact: exact,
    tableSource: table.source,
    settings,
    profitSoFar,
    through,
    projectedProfit: p.projected,
    days: p.days,
    daysInYear: p.daysInYear,
    dues,
    needsOwners,
    people,
    payments,
  };
}

export interface EstTaxDue {
  year: number;
  quarter: number;
  due: string;
  federalCents: number;
  stateCents: number;
  late: boolean;
}

/**
 * The quarter the owner should pay now (for the home card): turned on for its year, due in the next 7 days or
 * already past due, with nothing recorded paid for it yet. Quarters due before the helper was turned on are left out.
 */
export async function estTaxDue(db: Q, crypto: FieldCrypto, businessId: string, today?: string): Promise<EstTaxDue | null> {
  const now = today ?? (await todayOf(db, businessId));
  const thisYear = Number(now.slice(0, 4));
  for (const year of [thisYear - 1, thisYear]) {
    const settings = await estTaxSettings(db, crypto, businessId, year);
    if (!settings.saved) continue;
    const s = await estTaxSummary(db, crypto, businessId, year, now);
    const soon = quarterDueSoon(s.dues, now, 7);
    for (let q = 1; q <= 4; q++) {
      const due = s.dues[q - 1]!;
      if (settings.createdOn && due < settings.createdOn) continue;
      if (due > now && q !== soon) continue;
      if (s.payments.some((x) => x.quarter === q)) continue;
      const federalCents = s.people.reduce((t, x) => t + x.federal[q - 1]!.suggested, 0);
      const stateCents = s.people.reduce((t, x) => t + x.state[q - 1]!.suggested, 0);
      if (federalCents + stateCents <= 0) continue;
      return { year, quarter: q, due, federalCents, stateCents, late: due < now };
    }
  }
  return null;
}

const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The owner's reminder: amounts and the date only. */
export function estTaxReminderEmail(v: { business: string; due: EstTaxDue; link: string }) {
  const { due } = v;
  const parts = [`Your estimated tax payment for quarter ${due.quarter} of ${due.year} is due ${longDate(due.due)}.`, `Suggested federal payment: ${money(due.federalCents)}.`];
  if (due.stateCents) parts.push(`Suggested state payment: ${money(due.stateCents)}.`);
  parts.push("This is an estimate, not tax advice. Check it with your accountant.");
  const subject = `${v.business}: estimated tax due ${longDate(due.due)}`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const text = `${parts.join("\n\n")}\n\nSee it and record the payment: ${v.link}\n\nSAS Business`;
  const html = `${parts.map((x) => `<p>${esc(x)}</p>`).join("")}<p><a href="${esc(v.link)}">See it and record the payment</a></p><p>SAS Business</p>`;
  return { subject, text, html };
}

/** Background: emails the owners once, 7 days before each due date, for businesses that turned the helper on. */
export async function remindEstimatedTax(db: Db, crypto: FieldCrypto, publicUrl: string, today?: string): Promise<{ sent: number }> {
  let sent = 0;
  const rows = (await db.query("SELECT DISTINCT business_id FROM est_tax_settings WHERE year >= extract(year FROM now())::int - 1")).rows;
  for (const { business_id: businessId } of rows) {
    try {
      const due = await estTaxDue(db, crypto, businessId, today);
      if (!due || due.late) continue;
      const done = await db.query("SELECT 1 FROM est_tax_reminders WHERE business_id = $1 AND year = $2 AND quarter = $3", [businessId, due.year, due.quarter]);
      if (done.rowCount) continue;
      const mail = await mailSettings(db, crypto, businessId);
      if (!mail) continue;
      const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
      const email = estTaxReminderEmail({ business: b.display_name || b.name, due, link: `${publicUrl.replace(/\/$/, "")}/accounting/books/estimated-tax` });
      const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
      let ok = 0;
      for (const o of owners) {
        try {
          await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
          ok++;
        } catch {
          // Tried again on the next run.
        }
      }
      if (!ok) continue;
      sent += ok;
      await db.query("INSERT INTO est_tax_reminders (business_id, year, quarter) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [businessId, due.year, due.quarter]);
      await recordAudit(db, { action: "est_tax.reminder_sent", outcome: "success", businessId, metadata: { year: due.year, quarter: due.quarter } });
    } catch {
      // One business's problem doesn't stop the others.
    }
  }
  return { sent };
}
