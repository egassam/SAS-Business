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
  /**
   * Amounts not yet confirmed from an official source. While any are listed, payroll can't use the year
   * (`federalYear` returns null), so nothing is ever worked out from a number that wasn't checked.
   */
  pending?: string[];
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
  2027: {
    year: 2027,
    // Worksheet 1A lines 1g and 1k: unchanged from 2026.
    adjustment: { married: 12_900, other: 8_600 },
    allowance: 4_300,
    standard: {
      married: b([[0, 0, 0], [20_300, 0, 10], [45_900, 2_560, 12], [124_350, 11_974, 22], [238_550, 37_098, 24], [436_950, 84_714, 32], [549_400, 120_698, 35], [813_950, 213_290.5, 37]]),
      single: b([[0, 0, 0], [8_000, 0, 10], [20_800, 1_280, 12], [60_025, 5_987, 22], [117_125, 18_549, 24], [216_325, 42_357, 32], [272_550, 60_349, 35], [669_375, 199_237.75, 37]]),
      head: b([[0, 0, 0], [16_325, 0, 10], [34_575, 1_825, 12], [85_975, 7_993, 22], [125_425, 16_672, 24], [224_625, 40_480, 32], [280_875, 58_480, 35], [677_675, 197_360, 37]]),
    },
    step2: {
      married: b([[0, 0, 0], [16_600, 0, 10], [29_400, 1_280, 12], [68_625, 5_987, 22], [125_725, 18_549, 24], [224_925, 42_357, 32], [281_150, 60_349, 35], [413_425, 106_645.25, 37]]),
      single: b([[0, 0, 0], [8_300, 0, 10], [14_700, 640, 12], [34_313, 2_993.5, 22], [62_863, 9_274.5, 24], [112_463, 21_178.5, 32], [140_575, 30_174.5, 35], [338_988, 99_618.88, 37]]),
      head: b([[0, 0, 0], [12_463, 0, 10], [21_588, 912.5, 12], [47_288, 3_996.5, 22], [67_013, 8_336, 24], [116_613, 20_240, 32], [144_738, 29_240, 35], [343_138, 98_680, 37]]),
    },
    // Rates set by law, unchanged. The two amounts below are NOT confirmed for 2027 yet (see `pending`):
    // they repeat 2026's only so the shape is complete, and payroll can't use the year until they're checked.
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
    source: "IRS Publication 15-T (2027, dated December 2, 2026); Publication 15 (2027) not yet published",
    pending: [
      "Social Security wage base for 2027 (Social Security Administration's 2027 fact sheet; its site refuses automated downloads)",
      "Form 1099-NEC threshold for 2027 ($2,000 in 2026, adjusted for inflation from 2027; Publication 15 (2027) or the 1099 instructions)",
    ],
  },
};

/** The year's federal rules, or null when the app doesn't have that year's tables yet, or some of its amounts aren't confirmed (payroll must not guess). */
export function federalYear(year: number): FederalYear | null {
  const fy = FEDERAL_YEARS[year];
  return fy && !fy.pending?.length ? fy : null;
}

/** A year's federal tables even while some amounts are pending: only for checking a set's worked examples. */
export function federalYearDraft(year: number): FederalYear | null {
  return FEDERAL_YEARS[year] ?? null;
}

export const PAYROLL_YEARS = Object.keys(FEDERAL_YEARS).map(Number).filter((y) => federalYear(y));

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

// ---- One paycheck -----------------------------------------------------------------------

export const PAY_KINDS = ["employee", "contractor"] as const;
export type PayKind = (typeof PAY_KINDS)[number];

/** How someone is paid. A person can have more than one (an hourly rate plus commission, say). Amounts in cents; commission in basis points (1% = 100). */
export interface PayRates {
  hourlyCents: number;
  /** Per year. */
  salaryCents: number;
  /** A set amount for each service they do. */
  perServiceCents: number;
  /** A share of the price of the services they do. */
  commissionBps: number;
}
export const NO_RATES: PayRates = { hourlyCents: 0, salaryCents: 0, perServiceCents: 0, commissionBps: 0 };

/** What someone did in the pay period. */
export interface PayWork {
  /** Hours, to two decimals. */
  hours: number;
  overtimeHours: number;
  /** Services they did, and what those services sold for (before tax and tips). */
  services: number;
  serviceSalesCents: number;
  /** Tips clients paid through the business, passed on in this paycheck. */
  tipsCents: number;
  /** A bonus or anything else added by hand. */
  bonusCents: number;
}
export const NO_WORK: PayWork = { hours: 0, overtimeHours: 0, services: 0, serviceSalesCents: 0, tipsCents: 0, bonusCents: 0 };

export interface PayEarnings {
  regularCents: number;
  overtimeCents: number;
  salaryCents: number;
  perServiceCents: number;
  commissionCents: number;
  tipsCents: number;
  bonusCents: number;
  grossCents: number;
}

/** Gross pay for the period. Overtime is paid at 1.5 times the hourly rate. */
export function earnings(rates: PayRates, work: PayWork, frequency: PayFrequency): PayEarnings {
  const regularCents = roundCents(work.hours * rates.hourlyCents);
  const overtimeCents = roundCents(work.overtimeHours * rates.hourlyCents * 1.5);
  const salaryCents = roundCents(rates.salaryCents / PERIODS_PER_YEAR[frequency]);
  const perServiceCents = work.services * rates.perServiceCents;
  const commissionCents = roundCents((work.serviceSalesCents * rates.commissionBps) / 10_000);
  const e = { regularCents, overtimeCents, salaryCents, perServiceCents, commissionCents, tipsCents: work.tipsCents, bonusCents: work.bonusCents };
  return { ...e, grossCents: Object.values(e).reduce((a, n) => a + n, 0) };
}

export interface Paycheck extends PayEarnings {
  federalIncomeTaxCents: number;
  socialSecurityCents: number;
  medicareCents: number;
  additionalMedicareCents: number;
  stateIncomeTaxCents: number;
  /** Other state and local amounts taken out of pay (disability, family leave, city income tax). Missing on checks from before these existed. */
  stateDeductions: { label: string; cents: number }[];
  netCents: number;
  employer: { socialSecurityCents: number; medicareCents: number; futaCents: number; suiCents: number; totalCents: number };
  /** Wages counted toward each wage base this period (for year-to-date totals and forms). */
  socialSecurityWagesCents: number;
  futaWagesCents: number;
  suiWagesCents: number;
}

export interface PaycheckInput {
  fy: FederalYear;
  kind: PayKind;
  frequency: PayFrequency;
  w4: FederalW4;
  earnings: PayEarnings;
  /** This person's wages this year before this paycheck. */
  ytdWagesCents: number;
  /** State income tax for this paycheck (from the state rules). */
  stateIncomeTaxCents: number;
  /** Other state and local amounts taken out of pay (from the state rules). */
  stateDeductions?: { label: string; cents: number }[];
  /** The employer's state unemployment rate (0.027 = 2.7%) and the state's taxable wage base for the year. */
  suiRate: number;
  suiWageBaseCents: number;
  futaCreditReduction?: number;
}

/** The total of a paycheck's other state and local deductions (0 on checks from before they existed). */
export const stateDeductionsTotal = (d: { cents: number }[] | undefined) => (d ?? []).reduce((t, x) => t + x.cents, 0);

/** Taxes and take-home pay for one paycheck. Contractors are paid in full: nothing is withheld and there are no employer taxes. */
export function paycheck(i: PaycheckInput): Paycheck {
  const e = i.earnings;
  if (i.kind === "contractor") {
    return {
      ...e,
      federalIncomeTaxCents: 0, socialSecurityCents: 0, medicareCents: 0, additionalMedicareCents: 0, stateIncomeTaxCents: 0, stateDeductions: [], netCents: e.grossCents,
      employer: { socialSecurityCents: 0, medicareCents: 0, futaCents: 0, suiCents: 0, totalCents: 0 },
      socialSecurityWagesCents: 0, futaWagesCents: 0, suiWagesCents: 0,
    };
  }
  const fit = federalIncomeTax(i.fy, e.grossCents, i.frequency, i.w4);
  const f = fica(i.fy, e.grossCents, i.ytdWagesCents);
  const u = futa(i.fy, e.grossCents, i.ytdWagesCents, i.futaCreditReduction ?? 0);
  const suiWages = Math.max(0, Math.min(e.grossCents, i.suiWageBaseCents - i.ytdWagesCents));
  const sui = roundCents(suiWages * i.suiRate);
  const stateDeductions = (i.stateDeductions ?? []).filter((d) => d.cents > 0);
  const withheld = fit + f.socialSecurityCents + f.medicareCents + f.additionalMedicareCents + i.stateIncomeTaxCents + stateDeductionsTotal(stateDeductions);
  return {
    ...e,
    federalIncomeTaxCents: fit,
    socialSecurityCents: f.socialSecurityCents,
    medicareCents: f.medicareCents,
    additionalMedicareCents: f.additionalMedicareCents,
    stateIncomeTaxCents: i.stateIncomeTaxCents,
    stateDeductions,
    // Taxes never take more than the paycheck; what can't be withheld is noted on the run.
    netCents: Math.max(0, e.grossCents - withheld),
    employer: {
      socialSecurityCents: f.employerSocialSecurityCents,
      medicareCents: f.employerMedicareCents,
      futaCents: u.futaCents,
      suiCents: sui,
      totalCents: f.employerSocialSecurityCents + f.employerMedicareCents + u.futaCents + sui,
    },
    socialSecurityWagesCents: f.socialSecurityWagesCents,
    futaWagesCents: u.futaWagesCents,
    suiWagesCents: suiWages,
  };
}

/** The pay date's tax year must have federal tables, and the work state must be ready. */
export function payrollReadyProblem(payDate: string, workStates: string[], isReady: (code: string) => boolean, dateProblem: (code: string, payDate: string) => string | null = () => null): string | null {
  const year = Number(payDate.slice(0, 4));
  if (!federalYear(year)) return `The ${year} federal tax tables aren't in the app yet (the IRS publishes them each December). Payroll for ${year} pay dates opens once they are added.`;
  const notReady = [...new Set(workStates)].filter((s) => !isReady(s));
  if (notReady.length) return `Payroll isn't ready yet for people who work in ${notReady.join(", ")}. The app doesn't calculate that state yet: enter your own state income tax rate under Payroll → Tax tables → Your own rates.`;
  for (const s of new Set(workStates)) {
    const p = dateProblem(s, payDate);
    if (p) return p;
  }
  return null;
}
