/**
 * State income tax withholding, from each state's own publication for the year.
 * Every number here is copied from the source named next to it, and each state's
 * worked examples are tests (packages/core/test/payroll-states.test.ts). A state
 * or date not covered returns a plain problem instead of a guess.
 */
import type { FederalW4, PayFrequency } from "./payroll.js";
import { DEFAULT_W4, PERIODS_PER_YEAR } from "./payroll.js";
import { payrollState } from "./payroll-states.js";

/** What the employee put on the state's own withholding form. Unused fields stay 0. */
export interface StateW4 {
  /** False: no state form on file, so the state's default applies. */
  onFile: boolean;
  /** The state form's filing status (ids in STATE_FORMS). */
  status: string;
  /** NC-4 allowances; IL-W-4 line 1; G-4 dependent allowances (line 4). */
  allowances: number;
  /** IL-W-4 line 2; G-4 additional allowances (line 5). */
  allowances2: number;
  /** IA W-4: the total allowance amount, in cents per year. */
  allowanceCents: number;
  /** AZ A-4: the percentage chosen, in basis points (200 = 2.0%). */
  percentBps: number;
  /** Extra withholding asked for, each paycheck. */
  extraCents: number;
  /** Claimed exempt (or AZ's zero percentage). */
  exempt: boolean;
}
export const NO_STATE_W4: StateW4 = { onFile: false, status: "", allowances: 0, allowances2: 0, allowanceCents: 0, percentBps: 0, extraCents: 0, exempt: false };

type Field = "allowances" | "allowances2" | "allowanceCents" | "percent";
export interface StateForm {
  /** The form's name, like "IL-W-4". Null: the state uses the federal W-4. */
  form: string | null;
  statuses: { id: string; label: string }[];
  fields: { field: Field; label: string; hint?: string }[];
  /** What the app does when no state form is on file. */
  noForm: string;
  /** Whether the form has an extra-amount line and an exempt option. */
  extra: boolean;
  exempt: boolean;
  source: string;
}

export const AZ_PERCENTS = [50, 100, 150, 200, 250, 300, 350] as const;

export const STATE_FORMS: Record<string, StateForm> = {
  AZ: {
    form: "A-4",
    statuses: [],
    fields: [{ field: "percent", label: "Percentage chosen on Form A-4" }],
    noForm: "Without a Form A-4, Arizona requires 2.0% of gross taxable wages.",
    extra: true,
    exempt: true,
    source: "Arizona Form A-4 (2026), ADOR 10121",
  },
  GA: {
    form: "G-4",
    statuses: [
      { id: "single", label: "A. Single" },
      { id: "mfj_both", label: "B. Married filing joint, both spouses working" },
      { id: "mfj_one", label: "C. Married filing joint, one spouse working" },
      { id: "mfs", label: "D. Married filing separate" },
      { id: "head", label: "E. Head of household" },
    ],
    fields: [
      { field: "allowances", label: "Dependent allowances (line 4)" },
      { field: "allowances2", label: "Additional allowances (line 5)" },
    ],
    noForm: "Without a Form G-4, Georgia withholds as single with zero allowances.",
    extra: true,
    exempt: true,
    source: "Georgia Employer's Withholding Tax Guide 2026 (revised September 2026), percentage method, Table E",
  },
  IA: {
    form: "IA W-4 (2024 or later)",
    statuses: [
      { id: "other", label: "Other, or married filing jointly with a spouse who has earned income" },
      { id: "head", label: "Head of household" },
      { id: "mfj_one", label: "Married filing jointly, spouse has no earned income, or qualified surviving spouse" },
    ],
    fields: [{ field: "allowanceCents", label: "Total allowance amount ($ per year)", hint: "The dollar total from the IA W-4." }],
    noForm: "Without an IA W-4, Iowa withholds at an allowance amount of zero.",
    extra: true,
    exempt: true,
    source: "Iowa Withholding Formula, effective January 1, 2026 (released November 2025)",
  },
  IL: {
    form: "IL-W-4",
    statuses: [],
    fields: [
      { field: "allowances", label: "Basic allowances (line 1)" },
      { field: "allowances2", label: "Additional allowances (line 2)" },
    ],
    noForm: "Without an IL-W-4, Illinois withholds on all wages with no exemptions.",
    extra: true,
    exempt: true,
    source: "Illinois Booklet IL-700-T 2026 (R-12/25), automated payroll method",
  },
  NC: {
    form: "NC-4",
    statuses: [
      { id: "single", label: "Single, married, or surviving spouse" },
      { id: "head", label: "Head of household" },
    ],
    fields: [{ field: "allowances", label: "Allowances" }],
    noForm: "Without an NC-4, North Carolina withholds as single with no allowances.",
    extra: true,
    exempt: true,
    source: "North Carolina NC-30 2026 (Web 11-25), annualized method",
  },
  UT: {
    form: null,
    statuses: [],
    fields: [],
    noForm: "Utah uses the federal W-4's filing status (married filing jointly uses the married schedule; everyone else, single).",
    extra: false,
    exempt: false,
    source: "Utah Publication 14 (Rev. 4/25 for pay periods starting before June 1, 2026; Rev. 4/26 from June 1, 2026)",
  },
};

export interface StateTaxInput {
  code: string;
  payDate: string;
  periodStart: string;
  frequency: PayFrequency;
  /** State taxable wages for this paycheck. */
  wagesCents: number;
  /** Use this year's numbers instead of the pay date's year (tables carried forward). */
  numbersYear?: number;
  federalW4: FederalW4;
  stateW4: StateW4;
}

export type StateTaxResult = { cents: number; problem?: undefined } | { cents?: undefined; problem: string };

const round = (n: number) => Math.round(n);
const year = (d: string) => Number(d.slice(0, 4));
/** Which year's numbers to use: the pay date's year, or an earlier year carried forward. */
const numbersYear = (i: StateTaxInput) => i.numbersYear ?? year(i.payDate);
const notYet = (name: string, y: number) => ({
  problem: `${name} withholding for ${y} isn't in the app yet. Update the app once the state publishes its ${y} tables; or, if ${name} hasn't changed them, choose to keep using ${y - 1}'s on the Tax tables screen.`,
});

// ---- Arizona: a percentage of gross taxable wages (Form A-4) --------------------------------------
function arizona(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Arizona", year(i.payDate));
  const w = i.stateW4;
  if (w.onFile && w.exempt) return { cents: 0 };
  const bps = w.onFile ? w.percentBps : 200;
  return { cents: round((i.wagesCents * bps) / 10_000) + (w.onFile ? w.extraCents : 0) };
}

// ---- Illinois: 4.95% of wages less exemptions (IL-700-T automated payroll method) -------------------
function illinois(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Illinois", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0 };
  const exemptions = round(((w.allowances * 2925_00 + w.allowances2 * 1000_00) / PERIODS_PER_YEAR[i.frequency]));
  return { cents: round(Math.max(0, i.wagesCents - exemptions) * 0.0495) + w.extraCents };
}

// ---- North Carolina: annualized method, 4.09%, rounded to the whole dollar (NC-30) -----------------
function northCarolina(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("North Carolina", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const deduction = w.status === "head" ? 19_125_00 : 12_750_00;
  const net = Math.max(0, i.wagesCents * p - deduction - w.allowances * 2_500_00);
  return { cents: round((net * 0.0409) / p / 100) * 100 + w.extraCents };
}

// ---- Utah: Publication 14 schedules, every line in whole dollars -----------------------------------
/** [rate, single base, single threshold, married base, married threshold] per period, in dollars. */
type UtahSchedule = Record<PayFrequency, readonly [number, number, number, number]>;
const UTAH: { from: string; rate: number; s: UtahSchedule }[] = [
  // Rev. 4/25 (effective June 1, 2025): still in effect for pay periods starting before June 1, 2026.
  { from: "2025-06-01", rate: 0.045, s: { weekly: [9, 175, 17, 350], biweekly: [17, 350, 35, 701], semimonthly: [19, 379, 38, 759], monthly: [38, 759, 75, 1518] } },
  // Rev. 4/26: pay periods starting on or after June 1, 2026 (rate 4.45%, S.B. 60).
  { from: "2026-06-01", rate: 0.0445, s: { weekly: [9, 180, 19, 360], biweekly: [19, 360, 37, 719], semimonthly: [20, 390, 40, 779], monthly: [40, 779, 81, 1558] } },
];
function utah(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Utah", year(i.payDate));
  const v = [...UTAH].reverse().find((u) => i.periodStart >= u.from) ?? UTAH[0]!;
  const married = i.federalW4.filingStatus === "married";
  const [sb, st, mb, mt] = v.s[i.frequency];
  const base = married ? mb : sb;
  const threshold = married ? mt : st;
  const wages = i.wagesCents / 100;
  const line2 = round(wages * v.rate);
  const line4 = Math.max(0, wages - threshold);
  const line5 = round(line4 * 0.013);
  const line6 = Math.max(0, base - line5);
  return { cents: Math.max(0, line2 - line6) * 100 };
}

// ---- Georgia: percentage method, Table E (rate 4.99% for wages paid from May 11, 2026) ------------
/** [married filing joint, single/head, married filing separate, each allowance] per period, in cents. */
const GEORGIA_TABLE_E: Record<PayFrequency, readonly [number, number, number, number]> = {
  weekly: [576_92, 288_46, 288_46, 96_15],
  biweekly: [1153_85, 576_92, 576_92, 192_31],
  semimonthly: [1250_00, 625_00, 625_00, 208_33],
  monthly: [2500_00, 1250_00, 1250_00, 416_67],
};
export const GEORGIA_NEW_RATE_FROM = "2026-05-11";
function georgia(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Georgia", year(i.payDate));
  if (i.payDate < GEORGIA_NEW_RATE_FROM) {
    return { problem: "Georgia pay dates before May 11, 2026 used the 5.19% rate and older deductions, which Georgia no longer publishes. Run payroll in Georgia for pay dates from May 11, 2026." };
  }
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const [mfj, single, mfs, each] = GEORGIA_TABLE_E[i.frequency];
  // Married couples, both having income, use the married-filing-separate column.
  const deduction = w.status === "mfj_one" ? mfj : w.status === "mfj_both" || w.status === "mfs" ? mfs : single;
  const taxable = Math.max(0, i.wagesCents - deduction - (w.allowances + w.allowances2) * each);
  return { cents: round(taxable * 0.0499) + w.extraCents };
}

// ---- Iowa: four-step formula, 3.8% (Iowa Withholding Formula 2026) --------------------------------
/** Deduction per period (cents): [other, head of household, married filing jointly with spouse having no earned income]. */
const IOWA_D: Record<PayFrequency, readonly [number, number, number]> = {
  weekly: [250_00, 375_00, 500_00],
  biweekly: [500_00, 750_00, 1000_00],
  semimonthly: [541_67, 812_50, 1083_33],
  monthly: [1083_33, 1625_00, 2166_67],
};
function iowa(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Iowa", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0 };
  const [other, head, mfjOne] = IOWA_D[i.frequency];
  const d = w.status === "head" ? head : w.status === "mfj_one" ? mfjOne : other;
  const t1 = Math.max(0, i.wagesCents - d);
  const t2 = round(t1 * 0.038);
  const t3 = Math.max(0, t2 - round(w.allowanceCents / PERIODS_PER_YEAR[i.frequency]));
  return { cents: t3 + w.extraCents };
}

const RULES: Record<string, (i: StateTaxInput) => StateTaxResult> = { AZ: arizona, GA: georgia, IA: iowa, IL: illinois, NC: northCarolina, UT: utah };
export const STATES_WITH_INCOME_TAX_RULES = Object.keys(RULES);

/**
 * State income tax for one paycheck, or why it can't be worked out.
 * Ready states with no income tax withhold 0; a state that isn't ready returns null.
 */
export function stateWithholding(i: StateTaxInput): StateTaxResult | null {
  if (payrollState(i.code)?.status !== "ready") return null;
  const rule = RULES[i.code];
  return rule ? rule(i) : { cents: 0 };
}

/** Why payroll can't run for this ready state on this pay date (the year's rules aren't in yet), or null. */
export function stateDateProblem(code: string, payDate: string, numbersYear?: number): string | null {
  const rule = RULES[code];
  if (!rule) return null;
  const r = rule({ code, payDate, periodStart: payDate, frequency: "monthly", wagesCents: 0, numbersYear, federalW4: DEFAULT_W4, stateW4: NO_STATE_W4 });
  return r.problem ?? null;
}

/** A problem with what was typed from the state form, or null. */
export function stateW4Problem(code: string, w: StateW4): string | null {
  const f = STATE_FORMS[code];
  if (!f || !w.onFile) return null;
  if (f.statuses.length && !f.statuses.some((s) => s.id === w.status)) return `Choose the filing status from their ${f.form}.`;
  if (w.allowances < 0 || w.allowances2 < 0 || !Number.isInteger(w.allowances) || !Number.isInteger(w.allowances2) || w.allowances > 99 || w.allowances2 > 99) return "Allowances are whole numbers from 0 to 99.";
  if (code === "AZ" && !w.exempt && !AZ_PERCENTS.includes(w.percentBps as (typeof AZ_PERCENTS)[number])) return "Choose the percentage they checked on Form A-4.";
  if (w.extraCents < 0 || w.allowanceCents < 0) return "Amounts can't be negative.";
  return null;
}
