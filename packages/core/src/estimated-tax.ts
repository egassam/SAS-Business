/**
 * Quarterly estimated tax helper (Replace QuickBooks part 7, owner 2026-12-16). An estimate, not tax advice.
 *
 * Every business type: a sole owner or single-member LLC pays income tax and self-employment tax on the
 * profit; partners pay both on their share; S-corp owners pay income tax on their share (no self-employment
 * tax on it); a C-corp pays the 21% corporate tax. Two ways, the business picks: this year's profit so far,
 * projected to the full year, through the brackets and standard deduction for each owner's filing status; or
 * the IRS safe harbor, last year's total tax (110% when last year's income was over $150,000, $75,000 married
 * filing separately) split in four. An optional state rate goes on top. Money is in cents.
 */
import type { EntityType } from "./ledger.js";

export type EstFilingStatus = "single" | "married_joint" | "married_separate" | "head_of_household";
export const EST_FILING_STATUSES: readonly EstFilingStatus[] = ["single", "married_joint", "married_separate", "head_of_household"];
export const EST_FILING_STATUS_LABELS: Record<EstFilingStatus, string> = {
  single: "Single",
  married_joint: "Married filing jointly",
  married_separate: "Married filing separately",
  head_of_household: "Head of household",
};

export type EstTaxMethod = "projection" | "safe_harbor";

export interface FederalTable {
  year: number;
  /** Where the figures come from. */
  source: string;
  standardDeduction: Record<EstFilingStatus, number>;
  /** Upper edge of each bracket (cents); the last rate has no edge. Rates in basis points. */
  brackets: Record<EstFilingStatus, { upTo: number[]; rates: number[] }>;
  /** Social Security wage base (self-employment tax stops at it). */
  wageBase: number;
  /** Additional Medicare tax (0.9%) starts above these. */
  addlMedicare: Record<EstFilingStatus, number>;
}

const RATES = [1000, 1200, 2200, 2400, 3200, 3500, 3700];
const d = (n: number) => n * 100;

/** 2026: IRS Revenue Procedure 2025-32 (with the 2025 tax law), and the Social Security Administration's 2026 wage base. */
export const FEDERAL_2026: FederalTable = {
  year: 2026,
  source: "IRS Revenue Procedure 2025-32 and the 2026 Social Security wage base",
  standardDeduction: { single: d(16100), married_joint: d(32200), married_separate: d(16100), head_of_household: d(24150) },
  brackets: {
    single: { upTo: [12400, 50400, 105700, 201775, 256225, 640600].map(d), rates: RATES },
    married_joint: { upTo: [24800, 100800, 211400, 403550, 512450, 768700].map(d), rates: RATES },
    married_separate: { upTo: [12400, 50400, 105700, 201775, 256225, 384350].map(d), rates: RATES },
    head_of_household: { upTo: [17700, 67450, 105700, 201750, 256200, 640600].map(d), rates: RATES },
  },
  wageBase: d(184500),
  addlMedicare: { single: d(200000), married_joint: d(250000), married_separate: d(125000), head_of_household: d(200000) },
};

/**
 * 2027: IRS Revenue Procedure 2026-35 (tax rate tables, section .01; standard deduction, section .15), and the 2027
 * Social Security wage base of $192,300 from the IRS's draft 2027 Publication 15 (the SSA's own notice wasn't read).
 * The additional Medicare tax thresholds are fixed in law (not adjusted for inflation).
 */
export const FEDERAL_2027: FederalTable = {
  year: 2027,
  source: "IRS Revenue Procedure 2026-35 and the 2027 Social Security wage base",
  standardDeduction: { single: d(16600), married_joint: d(33200), married_separate: d(16600), head_of_household: d(24925) },
  brackets: {
    single: { upTo: [12800, 52025, 109125, 208325, 264550, 661375].map(d), rates: RATES },
    married_joint: { upTo: [25600, 104050, 218250, 416650, 529100, 793650].map(d), rates: RATES },
    married_separate: { upTo: [12800, 52025, 109125, 208325, 264550, 396825].map(d), rates: RATES },
    head_of_household: { upTo: [18250, 69650, 109100, 208300, 264550, 661350].map(d), rates: RATES },
  },
  wageBase: d(192300),
  addlMedicare: { single: d(200000), married_joint: d(250000), married_separate: d(125000), head_of_household: d(200000) },
};

export const FEDERAL_TABLES: readonly FederalTable[] = [FEDERAL_2026, FEDERAL_2027];

/** The table for a year: its own, or the newest earlier one (marked so the screen can say so). */
export function federalTableFor(year: number): { table: FederalTable; exact: boolean } {
  const exact = FEDERAL_TABLES.find((t) => t.year === year);
  if (exact) return { table: exact, exact: true };
  const earlier = [...FEDERAL_TABLES].filter((t) => t.year < year).sort((a, b) => b.year - a.year)[0];
  return { table: earlier ?? FEDERAL_TABLES[0]!, exact: false };
}

export const C_CORP_RATE_BPS = 2100;
const SE_SHARE_BPS = 9235; // 92.35% of profit is subject to self-employment tax
const SS_BPS = 1240;
const MEDICARE_BPS = 290;
const ADDL_MEDICARE_BPS = 90;
const bps = (cents: number, rate: number) => Math.round((cents * rate) / 10000);

/** Income tax from the brackets on taxable income. */
export function incomeTax(table: FederalTable, status: EstFilingStatus, taxable: number): number {
  const { upTo, rates } = table.brackets[status];
  let tax = 0;
  let low = 0;
  for (let i = 0; i < rates.length; i++) {
    const high = upTo[i] ?? Infinity;
    if (taxable > low) tax += ((Math.min(taxable, high) - low) * rates[i]!) / 10000;
    low = high;
  }
  return Math.round(tax);
}

/** Self-employment tax on net earnings, and the half that's deductible (the employer-equivalent part). */
export function selfEmploymentTax(table: FederalTable, status: EstFilingStatus, profit: number): { tax: number; deductible: number } {
  if (profit <= 0) return { tax: 0, deductible: 0 };
  const net = bps(profit, SE_SHARE_BPS);
  if (net < 40000) return { tax: 0, deductible: 0 }; // under $400 owes none
  const ss = bps(Math.min(net, table.wageBase), SS_BPS);
  const medicare = bps(net, MEDICARE_BPS);
  const addl = bps(Math.max(0, net - table.addlMedicare[status]), ADDL_MEDICARE_BPS);
  return { tax: ss + medicare + addl, deductible: Math.round((ss + medicare) / 2) };
}

export interface OwnerTaxInput {
  status: EstFilingStatus;
  /** Other income for the year (a spouse's wages, interest), in cents. */
  otherIncome: number;
  /** Deductions beyond the standard deduction (retirement savings, the business income deduction), in cents. */
  otherDeductions: number;
}

export interface OwnerTaxEstimate {
  businessIncome: number;
  seTax: number;
  /** The income tax that comes from the business income (total income tax minus what the other income alone would owe). */
  incomeTax: number;
  total: number;
  taxable: number;
}

/**
 * One person's federal tax on their share of the business's profit for the year. With other income, only the
 * extra tax the business income adds counts, since a job's withholding usually covers the rest.
 */
export function estimateOwner(table: FederalTable, businessIncome: number, input: OwnerTaxInput, withSeTax: boolean): OwnerTaxEstimate {
  const se = withSeTax ? selfEmploymentTax(table, input.status, businessIncome) : { tax: 0, deductible: 0 };
  const std = table.standardDeduction[input.status];
  const taxableOf = (income: number) => Math.max(0, income - std - Math.max(0, input.otherDeductions));
  const taxable = taxableOf(businessIncome + input.otherIncome - se.deductible);
  const without = incomeTax(table, input.status, taxableOf(input.otherIncome));
  const inc = Math.max(0, incomeTax(table, input.status, taxable) - without);
  return { businessIncome, seTax: se.tax, incomeTax: inc, total: se.tax + inc, taxable };
}

/** Profit so far stretched to the whole year (by days). A finished year is its own total. */
export function projectYear(profitSoFar: number, year: number, through: string): { projected: number; days: number; daysInYear: number } {
  const start = Date.UTC(year, 0, 1);
  const daysInYear = Math.round((Date.UTC(year + 1, 0, 1) - start) / 86400000);
  const [y, m, dd] = through.split("-").map(Number);
  const days = Math.min(daysInYear, Math.max(0, Math.round((Date.UTC(y!, m! - 1, dd!) - start) / 86400000) + 1));
  if (days === 0) return { projected: 0, days, daysInYear };
  return { projected: Math.round((profitSoFar * daysInYear) / days), days, daysInYear };
}

/** Last year's tax for the safe harbor: 110% when last year's income was over $150,000 ($75,000 married filing separately). */
export function safeHarborYear(lastYearTax: number, lastYearIncome: number, status: EstFilingStatus, corporation = false): number {
  if (corporation) return Math.max(0, lastYearTax);
  const limit = status === "married_separate" ? d(75000) : d(150000);
  return Math.round(Math.max(0, lastYearTax) * (lastYearIncome > limit ? 1.1 : 1));
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, day: number) => `${y}-${pad(m)}-${pad(day)}`;

/** A due date on a weekend moves to Monday. */
export function nextWeekday(date: string): string {
  const [y, m, dd] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, dd!));
  while (t.getUTCDay() === 0 || t.getUTCDay() === 6) t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

/** The four due dates for a tax year: Apr 15, Jun 15, Sep 15 and Jan 15 of the next year (C-corps: Dec 15). */
export function estDueDates(year: number, corporation = false): [string, string, string, string] {
  return [iso(year, 4, 15), iso(year, 6, 15), iso(year, 9, 15), corporation ? iso(year, 12, 15) : iso(year + 1, 1, 15)].map(nextWeekday) as [string, string, string, string];
}

/** Whether a business type's owners pay self-employment tax on their share. */
export const paysSeTax = (entity: EntityType) => entity === "sole_owner" || entity === "single_llc" || entity === "partnership";

export interface QuarterPlan {
  quarter: 1 | 2 | 3 | 4;
  due: string;
  /** What to pay this quarter: the year's amount up to this quarter (25%, 50%, 75%, 100%), less what's paid. */
  suggested: number;
  paid: number;
}

/**
 * Each quarter's suggested payment: a quarter of the year's amount, catching up on any shortfall from earlier
 * quarters and counting earlier overpayments. paidByQuarter[i] is what was paid toward quarter i+1.
 */
export function quarterPlan(annual: number, dues: readonly string[], paidByQuarter: readonly number[]): QuarterPlan[] {
  let paidBefore = 0;
  return dues.map((due, i) => {
    const upTo = Math.round((Math.max(0, annual) * (i + 1)) / 4);
    const suggested = Math.max(0, upTo - paidBefore);
    const paid = paidByQuarter[i] ?? 0;
    paidBefore += paid;
    return { quarter: (i + 1) as 1 | 2 | 3 | 4, due, suggested, paid };
  });
}

/** The quarter whose reminder is due: due within `days` days (on or after today), or null. */
export function quarterDueSoon(dues: readonly string[], today: string, days = 7): number | null {
  const [y, m, dd] = today.split("-").map(Number);
  const limit = new Date(Date.UTC(y!, m! - 1, dd! + days)).toISOString().slice(0, 10);
  const i = dues.findIndex((due) => due >= today && due <= limit);
  return i < 0 ? null : i + 1;
}
