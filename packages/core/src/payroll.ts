/**
 * Payroll: federal taxes on wages. Every number comes from the IRS's own
 * publications for the year, kept as data (FEDERAL_YEARS), so a new year is a
 * new entry, not new code. States plug in separately (payroll-states.ts).
 *
 * Sources (2026): Publication 15-T (2026), Worksheet 1A and the Annual Percentage
 * Method tables, https://www.irs.gov/publications/p15t ; Publication 15 (2026),
 * https://www.irs.gov/publications/p15 (social security, Medicare, Additional
 * Medicare Tax, FUTA, supplemental wages).
 *
 * Money is in cents everywhere except inside the IRS tables, which are in dollars
 * as published.
 */

export const PAY_FREQUENCIES = ["weekly", "biweekly", "semimonthly", "monthly"] as const;
export type PayFrequency = (typeof PAY_FREQUENCIES)[number];
/** Pay periods per year (Publication 15-T, Table 3). */
export const PERIODS_PER_YEAR: Record<PayFrequency, number> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };
export const PAY_FREQUENCY_LABELS: Record<PayFrequency, string> = { weekly: "Every week", biweekly: "Every 2 weeks", semimonthly: "Twice a month", monthly: "Once a month" };

/** Form W-4 filing status. On a 2019-or-earlier form, "married" is married and "single" covers "married, but withhold at the higher single rate". */
export const FILING_STATUSES = ["single", "married", "head"] as const;
export type FilingStatus = (typeof FILING_STATUSES)[number];
export const FILING_STATUS_LABELS: Record<FilingStatus, string> = {
  single: "Single or married filing separately",
  married: "Married filing jointly",
  head: "Head of household",
};

/** What the employee put on their Form W-4. Amounts in cents. */
export interface FederalW4 {
  /** "2020": a Form W-4 from 2020 or later. "2019": an older form with allowances. */
  form: "2020" | "2019";
  filingStatus: FilingStatus;
  /** Step 2(c): two jobs, or married with a working spouse (box checked). */
  multipleJobs: boolean;
  /** Step 3: credits for dependents, per year. */
  dependentsCents: number;
  /** Step 4(a): other income, per year. */
  otherIncomeCents: number;
  /** Step 4(b): deductions, per year. */
  deductionsCents: number;
  /** Step 4(c) (or line 6 of an older form): extra withholding every paycheck. */
  extraCents: number;
  /** Older forms only: withholding allowances. */
  allowances: number;
  /** Claimed exemption from withholding (no federal income tax is withheld; FICA still applies). */
  exempt: boolean;
}

export const DEFAULT_W4: FederalW4 = { form: "2020", filingStatus: "single", multipleJobs: false, dependentsCents: 0, otherIncomeCents: 0, deductionsCents: 0, extraCents: 0, allowances: 0, exempt: false };

/** One row of an Annual Percentage Method table: at least `over` dollars, tax is `base` plus `pct`% of the amount over `over`. */
export type Bracket = readonly [over: number, base: number, pct: number];

export interface FederalYear {
  year: number;
  /** Worksheet 1A line 1g, when the Step 2 box is not checked. */
  adjustment: { married: number; other: number };
  /** Worksheet 1A line 1k: per allowance on a 2019-or-earlier form. */
  allowance: number;
  standard: Record<FilingStatus, readonly Bracket[]>;
  step2: Record<FilingStatus, readonly Bracket[]>;
  socialSecurityRate: number;
  socialSecurityWageBaseCents: number;
  medicareRate: number;
  additionalMedicareRate: number;
  additionalMedicareThresholdCents: number;
  futaRate: number;
  /** The most a state's unemployment tax can take off FUTA (states with a credit reduction get less). */
  futaMaxCredit: number;
  futaWageBaseCents: number;
  supplementalRate: number;
  /** Contractors paid this much or more in the year get a Form 1099-NEC. */
  form1099ThresholdCents: number;
  source: string;
}

const b = (rows: Array<[number, number, number]>): readonly Bracket[] => rows;

export const FEDERAL_YEARS: Record<number, FederalYear> = {
  2026: {
    year: 2026,
    adjustment: { married: 12_900, other: 8_600 },
    allowance: 4_300,
    standard: {
      married: b([[0, 0, 0], [19_300, 0, 10], [44_100, 2_480, 12], [120_100, 11_600, 22], [230_700, 35_932, 24], [422_850, 82_048, 32], [531_750, 116_896, 35], [788_000, 206_583.5, 37]]),
      single: b([[0, 0, 0], [7_500, 0, 10], [19_900, 1_240, 12], [57_900, 5_800, 22], [113_200, 17_966, 24], [209_275, 41_024, 32], [263_725, 58_448, 35], [648_100, 192_979.25, 37]]),
      head: b([[0, 0, 0], [15_550, 0, 10], [33_250, 1_770, 12], [83_000, 7_740, 22], [121_250, 16_155, 24], [217_300, 39_207, 32], [271_750, 56_631, 35], [656_150, 191_171, 37]]),
    },
    step2: {
      married: b([[0, 0, 0], [16_100, 0, 10], [28_500, 1_240, 12], [66_500, 5_800, 22], [121_800, 17_966, 24], [217_875, 41_024, 32], [272_325, 58_448, 35], [400_450, 103_291.75, 37]]),
      single: b([[0, 0, 0], [8_050, 0, 10], [14_250, 620, 12], [33_250, 2_900, 22], [60_900, 8_983, 24], [108_938, 20_512, 32], [136_163, 29_224, 35], [328_350, 96_489.63, 37]]),
      head: b([[0, 0, 0], [12_075, 0, 10], [20_925, 885, 12], [45_800, 3_870, 22], [64_925, 8_077.5, 24], [112_950, 19_603.5, 32], [140_175, 28_315.5, 35], [332_375, 95_585.5, 37]]),
    },
    socialSecurityRate: 0.062,
    socialSecurityWageBaseCents: 184_500_00,
    medicareRate: 0.0145,
    additionalMedicareRate: 0.009,
    additionalMedicareThresholdCents: 200_000_00,
    futaRate: 0.06,
    futaMaxCredit: 0.054,
    futaWageBaseCents: 7_000_00,
    supplementalRate: 0.22,
    form1099ThresholdCents: 2_000_00,
    source: "IRS Publication 15-T (2026) and Publication 15 (2026)",
  },
};

export const PAYROLL_YEARS = Object.keys(FEDERAL_YEARS).map(Number);

/** The year's federal rules, or null when the app doesn't have that year's tables yet (payroll must not guess). */
export function federalYear(year: number): FederalYear | null {
  return FEDERAL_YEARS[year] ?? null;
}

const roundCents = (n: number) => Math.round(n + Number.EPSILON);

/** Annual tax from a percentage-method table (dollars in, dollars out). */
export function annualTableTax(table: readonly Bracket[], annualDollars: number): number {
  let row = table[0]!;
  for (const r of table) if (annualDollars >= r[0]) row = r;
  return row[1] + ((annualDollars - row[0]) * row[2]) / 100;
}

/**
 * Federal income tax to withhold from one regular paycheck: Publication 15-T,
 * Worksheet 1A (percentage method for automated payroll systems).
 * `taxableCents`: this period's wages subject to federal income tax.
 */
export function federalIncomeTax(fy: FederalYear, taxableCents: number, frequency: PayFrequency, w4: FederalW4): number {
  if (w4.exempt || taxableCents <= 0) return 0;
  const periods = PERIODS_PER_YEAR[frequency];
  // Step 1: the adjusted annual wage amount.
  const annual = (taxableCents / 100) * periods;
  let adjusted: number;
  let status: FilingStatus = w4.filingStatus;
  let table: readonly Bracket[];
  if (w4.form === "2020") {
    const plus = annual + w4.otherIncomeCents / 100;
    const minus = w4.deductionsCents / 100 + (w4.multipleJobs ? 0 : status === "married" ? fy.adjustment.married : fy.adjustment.other);
    adjusted = Math.max(0, plus - minus);
    table = (w4.multipleJobs ? fy.step2 : fy.standard)[status];
  } else {
    // Older forms never use head of household.
    if (status === "head") status = "single";
    adjusted = Math.max(0, annual - w4.allowances * fy.allowance);
    table = fy.standard[status];
  }
  // Step 2: tentative withholding for the period.
  const tentative = annualTableTax(table, adjusted) / periods;
  // Step 3: credits (newer forms only).
  const credits = w4.form === "2020" ? w4.dependentsCents / 100 / periods : 0;
  const afterCredits = Math.max(0, tentative - credits);
  // Step 4: extra withholding.
  return roundCents(afterCredits * 100) + Math.max(0, w4.extraCents);
}

/** Supplemental wages (bonuses) paid separately: the flat rate (Publication 15, section 7). */
export function supplementalIncomeTax(fy: FederalYear, cents: number, exempt = false): number {
  return exempt ? 0 : roundCents(cents * fy.supplementalRate);
}

export interface FicaResult {
  socialSecurityCents: number;
  medicareCents: number;
  additionalMedicareCents: number;
  employerSocialSecurityCents: number;
  employerMedicareCents: number;
  /** Social security wages counted this period (stops at the wage base). */
  socialSecurityWagesCents: number;
}

/**
 * Social security and Medicare on this period's wages, given the year's wages
 * before this period. Social security stops at the wage base; Additional Medicare
 * Tax (employee only) applies to wages over the threshold in the year.
 */
export function fica(fy: FederalYear, wagesCents: number, ytdWagesCents: number): FicaResult {
  const ssWages = Math.max(0, Math.min(wagesCents, fy.socialSecurityWageBaseCents - ytdWagesCents));
  const over = Math.max(0, ytdWagesCents + wagesCents - Math.max(fy.additionalMedicareThresholdCents, ytdWagesCents));
  const ss = roundCents(ssWages * fy.socialSecurityRate);
  const med = roundCents(wagesCents * fy.medicareRate);
  return {
    socialSecurityCents: ss,
    medicareCents: med,
    additionalMedicareCents: roundCents(Math.min(over, wagesCents) * fy.additionalMedicareRate),
    employerSocialSecurityCents: ss,
    employerMedicareCents: med,
    socialSecurityWagesCents: ssWages,
  };
}

/**
 * Federal unemployment tax (employer only) on this period's wages, up to the wage
 * base for the year. `creditReduction` is the state's FUTA credit reduction for the
 * year (0 for most states).
 */
export function futa(fy: FederalYear, wagesCents: number, ytdWagesCents: number, creditReduction = 0): { futaWagesCents: number; futaCents: number } {
  const wages = Math.max(0, Math.min(wagesCents, fy.futaWageBaseCents - ytdWagesCents));
  const rate = fy.futaRate - fy.futaMaxCredit + creditReduction;
  return { futaWagesCents: wages, futaCents: roundCents(wages * rate) };
}

/** Checks a W-4 as typed in. */
export function w4Problem(w: FederalW4): string | null {
  if (!FILING_STATUSES.includes(w.filingStatus)) return "Choose a filing status.";
  if (w.form === "2019" && w.filingStatus === "head") return "Older W-4 forms (2019 or before) have no head of household. Choose single or married.";
  for (const [v, label] of [[w.dependentsCents, "Step 3"], [w.otherIncomeCents, "Step 4(a)"], [w.deductionsCents, "Step 4(b)"], [w.extraCents, "Step 4(c)"]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 10_000_000_00) return `Enter a dollar amount for ${label}, or 0.`;
  }
  if (!Number.isInteger(w.allowances) || w.allowances < 0 || w.allowances > 99) return "Enter the number of allowances (0 to 99).";
  return null;
}

/** Valid US Social Security number (or ITIN) shape: never 000, 666 or 9xx area for SSNs, never 00 group or 0000 serial. Returns digits only, or null. */
export function normalizeSsn(input: string): string | null {
  const d = input.replace(/\D/g, "");
  if (d.length !== 9) return null;
  const area = d.slice(0, 3);
  const group = d.slice(3, 5);
  const serial = d.slice(5);
  if (area === "000" || area === "666" || group === "00" || serial === "0000") return null;
  return d;
}
export const maskSsn = (digits: string) => `•••-••-${digits.slice(-4)}`;

/** Employer Identification Number: 9 digits, shown as 12-3456789. */
export function normalizeEin(input: string): string | null {
  const d = input.replace(/\D/g, "");
  if (d.length !== 9 || d.startsWith("00")) return null;
  return `${d.slice(0, 2)}-${d.slice(2)}`;
}
