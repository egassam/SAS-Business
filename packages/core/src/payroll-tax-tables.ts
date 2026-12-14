/**
 * Tax table versions, for the business (or its accountant) to approve.
 *
 * Each set is one government's withholding rules for one year: where they came
 * from, what's in them, and worked examples the app reruns on the spot, so the
 * person approving can see the tables reproduce the publication's own answers.
 * A pay run uses a set only after the business approves that set's revision.
 * A fix to a set raises its revision, which asks for approval again.
 *
 * New sets are drafted each year from the official publications (see
 * docs/TAX_UPDATES.md), and added only once every example matches.
 */
import { DEFAULT_W4, federalIncomeTax, federalYear, federalYearDraft, type FederalW4, type PayFrequency } from "./payroll.js";
import { NO_STATE_W4, STATES_WITH_INCOME_TAX_RULES, stateWithholding, type StateW4 } from "./payroll-state-tax.js";
import { payrollState } from "./payroll-states.js";

export type TaxExampleInput =
  | { kind: "federal"; frequency: PayFrequency; wagesCents: number; w4?: Partial<FederalW4> }
  | {
      kind: "state";
      frequency: PayFrequency;
      wagesCents: number;
      payDate?: string;
      periodStart?: string;
      federal?: Partial<FederalW4>;
      /** Federal income tax withheld from the paycheck, when the state subtracts it (Oregon). */
      federalTaxCents?: number;
      form?: Partial<StateW4>;
      /** Check this other deduction (like "New York City income tax") instead of state income tax. */
      line?: string;
    };

export interface TaxExample {
  label: string;
  /** True: printed in the publication itself. False: worked by hand from the publication's tables. */
  official: boolean;
  input: TaxExampleInput;
  expectedCents: number;
}

export interface TaxTableSet {
  /** "US-2026", "NC-2026". */
  id: string;
  /** "US" for federal, else the state code. */
  jurisdiction: string;
  year: number;
  /** Raised when the set is corrected; approval is for one revision. */
  revision: number;
  /** When this revision was added to the app (YYYY-MM-DD). */
  added: string;
  source: string;
  url: string;
  /** The numbers in this set, in plain words, for the person approving. */
  summary: string[];
  /** What changed from the year before (empty for the first year in the app). */
  changes: string[];
  examples: TaxExample[];
  /**
   * The state said its tables don't change: this year uses the numbers of the set
   * named here (like "NC-2026"), and `url` is the state's own notice saying so.
   */
  carriedFrom?: string;
}

const $ = (d: number) => Math.round(d * 100);
const fed = (frequency: PayFrequency, wages: number, w4: Partial<FederalW4> = {}) => ({ kind: "federal" as const, frequency, wagesCents: $(wages), w4 });
const st = (frequency: PayFrequency, wages: number, form: Partial<StateW4> = {}, more: { payDate?: string; periodStart?: string; federal?: Partial<FederalW4>; federalTaxCents?: number; line?: string } = {}) => ({
  kind: "state" as const,
  frequency,
  wagesCents: $(wages),
  form: { onFile: true, ...form },
  ...more,
});

export const TAX_TABLE_SETS: readonly TaxTableSet[] = [
  {
    id: "US-2026",
    jurisdiction: "US",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "IRS Publication 15-T (2026), Worksheet 1A percentage method, and Publication 15 (2026)",
    url: "https://www.irs.gov/pub/irs-pdf/p15t.pdf",
    summary: [
      "Federal income tax: percentage method for automated payroll (2020 and later W-4s, and older W-4s at $4,300 per allowance).",
      "Standard adjustment: $12,900 married filing jointly, $8,600 everyone else.",
      "Social Security 6.2% up to $184,500 in wages; Medicare 1.45%, plus 0.9% (employee only) over $200,000.",
      "FUTA 6.0% less up to a 5.4% credit, on the first $7,000. Supplemental wages 22%. Form 1099-NEC from $2,000.",
    ],
    changes: [],
    examples: [
      { label: "Single, every 2 weeks, $2,000", official: false, input: fed("biweekly", 2000), expectedCents: $(156.15) },
      { label: "Married filing jointly, every 2 weeks, $3,000", official: false, input: fed("biweekly", 3000, { filingStatus: "married" }), expectedCents: $(192.31) },
      { label: "Head of household, every 2 weeks, $2,000", official: false, input: fed("biweekly", 2000, { filingStatus: "head" }), expectedCents: $(114.92) },
      { label: "Step 2 checked, single, weekly, $1,000", official: false, input: fed("weekly", 1000, { multipleJobs: true }), expectedCents: $(135.1) },
      { label: "Older W-4, married, 2 allowances, monthly, $5,000", official: false, input: fed("monthly", 5000, { form: "2019", filingStatus: "married", allowances: 2 }), expectedCents: $(279.67) },
    ],
  },
  {
    id: "US-2027",
    jurisdiction: "US",
    year: 2027,
    revision: 1,
    added: "2026-12-14",
    source: "IRS Publication 15-T (2027), dated December 2, 2026: 2027 Percentage Method Tables for Automated Payroll Systems, Worksheet 1A",
    url: "https://www.irs.gov/pub/irs-pdf/p15t.pdf",
    summary: [
      "Federal income tax: percentage method for automated payroll (2020 and later W-4s, and older W-4s at $4,300 per allowance).",
      "Standard adjustment: $12,900 married filing jointly, $8,600 everyone else (same as 2026).",
      "NOT READY YET: the 2027 Social Security wage base and Form 1099-NEC threshold aren't confirmed from an official source. Payroll can't use 2027 until they are added.",
    ],
    changes: [
      "Every bracket is wider for inflation. Single: 10% now starts at $8,000 (was $7,500), 12% at $20,800 (was $19,900), 22% at $60,025 (was $57,900).",
      "Married filing jointly: 10% starts at $20,300 (was $19,300), 12% at $45,900 (was $44,100), 22% at $124,350 (was $120,100).",
      "Head of household: 10% starts at $16,325 (was $15,550), 12% at $34,575 (was $33,250).",
      "The Step 2 checkbox schedules changed the same way.",
    ],
    examples: [
      { label: "Single, every 2 weeks, $2,000", official: false, input: fed("biweekly", 2000), expectedCents: $(153.54) },
      { label: "Married filing jointly, every 2 weeks, $3,000", official: false, input: fed("biweekly", 3000, { filingStatus: "married" }), expectedCents: $(187.08) },
      { label: "Head of household, every 2 weeks, $2,000", official: false, input: fed("biweekly", 2000, { filingStatus: "head" }), expectedCents: $(110.92) },
      { label: "Step 2 checked, single, weekly, $1,000", official: false, input: fed("weekly", 1000, { multipleJobs: true }), expectedCents: $(132.4) },
      { label: "Step 2 checked, married, every 2 weeks, $2,500", official: false, input: fed("biweekly", 2500, { filingStatus: "married", multipleJobs: true }), expectedCents: $(213.54) },
      { label: "Step 2 checked, head of household, weekly, $900", official: false, input: fed("weekly", 900, { filingStatus: "head", multipleJobs: true }), expectedCents: $(75.73) },
      { label: "Older W-4, married, 2 allowances, monthly, $5,000", official: false, input: fed("monthly", 5000, { form: "2019", filingStatus: "married", allowances: 2 }), expectedCents: $(268.33) },
    ],
  },
  {
    id: "AZ-2026",
    jurisdiction: "AZ",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Arizona Form A-4 (2026) and its instructions",
    url: "https://azdor.gov/sites/default/files/document/FORMS_WITHHOLDING_2026_A-4_f.pdf",
    summary: ["The employee picks 0.5%, 1.0%, 1.5%, 2.0%, 2.5%, 3.0% or 3.5% of gross taxable wages, or zero, plus any extra.", "Without a Form A-4: 2.0%."],
    changes: [],
    examples: [
      { label: "2.5% plus $5 extra, every 2 weeks, $1,500", official: false, input: st("biweekly", 1500, { percentBps: 250, extraCents: $(5) }), expectedCents: $(42.5) },
      { label: "No Form A-4, every 2 weeks, $1,500", official: false, input: st("biweekly", 1500, { onFile: false }), expectedCents: $(30) },
    ],
  },
  {
    id: "CA-2026",
    jurisdiction: "CA",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "California DE 44, California Employer's Guide 2026 (Rev. 52 (4-26)), Method B exact calculation",
    url: "https://edd.ca.gov/siteassets/files/pdf_pub_ctr/de44.pdf",
    summary: [
      "Nothing is withheld when pay is at or under the low income exemption (for example $727 every 2 weeks single, $1,454 married with 2 or more allowances or head of household).",
      "Otherwise: wages less the estimated deduction (DE 4 Worksheet B allowances) and the standard deduction, taxed at 1.1% to 14.63% by filing status, less $168.30 a year per regular allowance.",
      "State disability insurance (SDI): 1.3% of all wages, with no wage cap.",
      "Without a DE 4: single with zero allowances.",
    ],
    changes: [],
    examples: [
      { label: "Single, 1 allowance, weekly, $210", official: true, input: st("weekly", 210, { status: "single", allowances: 1 }), expectedCents: 0 },
      { label: "Married, 2 regular and 1 estimated-deduction allowance, every 2 weeks, $1,600", official: true, input: st("biweekly", 1600, { status: "married", allowances: 2, allowances2: 1 }), expectedCents: $(2.38) },
      { label: "Married, 5 allowances, monthly, $5,100", official: true, input: st("monthly", 5100, { status: "married", allowances: 5 }), expectedCents: $(0.82) },
      { label: "Head of household, 3 allowances, weekly, $950", official: true, input: st("weekly", 950, { status: "head", allowances: 3 }), expectedCents: $(1.69) },
      { label: "SDI, every 2 weeks, $1,600", official: false, input: st("biweekly", 1600, { status: "married", allowances: 2 }, { line: "California SDI" }), expectedCents: $(20.8) },
    ],
  },
  {
    id: "GA-2026",
    jurisdiction: "GA",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Georgia Employer's Withholding Tax Guide 2026, revised September 2026 (percentage method, Table E)",
    url: "https://dor.georgia.gov/document/document/2026-employers-tax-guide-updated-september-2026/download",
    summary: [
      "4.99% of wages after the standard deduction and $5,000 per dependent allowance (per year), for pay dates from May 11, 2026.",
      "Standard deduction per year: $30,000 married filing jointly with one spouse working; $15,000 everyone else (married couples both working use $15,000 each).",
      "Pay dates before May 11, 2026 are not covered (Georgia no longer publishes those deductions).",
    ],
    changes: [],
    examples: [
      { label: "Married, one spouse working, 1 dependent, twice a month, $2,000", official: true, input: st("semimonthly", 2000, { status: "mfj_one", allowances: 1 }), expectedCents: $(27.03) },
      { label: "Head of household, 2 dependents, every 2 weeks, $935", official: true, input: st("biweekly", 935, { status: "head", allowances: 2 }), expectedCents: 0 },
    ],
  },
  {
    id: "IA-2026",
    jurisdiction: "IA",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Iowa Withholding Formula, effective January 1, 2026 (released November 2025)",
    url: "https://revenue.iowa.gov/media/53/download",
    summary: ["3.8% of wages after a deduction by filing status ($13,000, $19,500 or $26,000 a year), less the IA W-4 allowance amount, plus any extra."],
    changes: [],
    examples: [
      { label: "Other, $40 allowance, every 2 weeks, $2,100", official: true, input: st("biweekly", 2100, { status: "other", allowanceCents: $(40) }), expectedCents: $(59.26) },
      { label: "Married, spouse has no income, $80 allowance, every 2 weeks, $2,100", official: true, input: st("biweekly", 2100, { status: "mfj_one", allowanceCents: $(80) }), expectedCents: $(38.72) },
      { label: "Head of household, $160 allowance, every 2 weeks, $2,100", official: true, input: st("biweekly", 2100, { status: "head", allowanceCents: $(160) }), expectedCents: $(45.15) },
      { label: "Other, $40 allowance, monthly, $5,000", official: true, input: st("monthly", 5000, { status: "other", allowanceCents: $(40) }), expectedCents: $(145.5) },
    ],
  },
  {
    id: "IL-2026",
    jurisdiction: "IL",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Illinois Booklet IL-700-T 2026 (R-12/25), automated payroll method",
    url: "https://tax.illinois.gov/content/dam/soi/en/web/tax/forms/withholding/documents/currentyear/il-700-t.pdf",
    summary: ["4.95% of wages after $2,925 per IL-W-4 line 1 allowance and $1,000 per line 2 allowance (per year), plus any extra.", "Without an IL-W-4: 4.95% of all wages."],
    changes: [],
    examples: [
      { label: "2 basic and 2 additional allowances, weekly, $800", official: true, input: st("weekly", 800, { allowances: 2, allowances2: 2 }), expectedCents: $(32.13) },
      { label: "No IL-W-4, weekly, $800", official: false, input: st("weekly", 800, { onFile: false }), expectedCents: $(39.6) },
    ],
  },
  {
    id: "MA-2026",
    jurisdiction: "MA",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Massachusetts Circular M (Rev. 12/25), percentage method for wages paid from January 1, 2026; PFML employee share for 2026",
    url: "https://www.mass.gov/doc/massachusetts-circular-m-income-tax-withholding-tables-at-50-effective-january-1-2026/download",
    summary: [
      "Wages less Social Security and Medicare taken out (up to $2,000 a year) and the M-4 exemption factor (weekly $85 for 1; $19 each plus $66 for more), taxed at 5% a year (9% above $1,107,750), then divided by the pay periods.",
      "Head of household and blind amounts come off the result (weekly $2.31 and $2.12). Nothing is withheld below the floor (weekly $154) for someone claiming exemptions.",
      "Paid family and medical leave (PFML): the employee's share is at most 0.46% (0.18% family, 0.28% medical) of wages up to $184,500; the app takes that most. A business that pays part of it for employees can't set that yet.",
      "Without an M-4: zero exemptions. Circular M has no worked example for wages, so these are worked by hand; the 0-exemption ones match the circular's own wage-bracket table (for example $21.93 at $470 to $480 a week).",
    ],
    changes: [],
    examples: [
      { label: "No exemptions, weekly, $475", official: false, input: st("weekly", 475, {}), expectedCents: $(21.93) },
      { label: "2 exemptions, weekly, $1,000", official: false, input: st("weekly", 1000, { allowances: 2 }), expectedCents: $(40.98) },
      { label: "Head of household, 1 exemption, every 2 weeks, $2,000", official: false, input: st("biweekly", 2000, { status: "head", allowances: 1 }), expectedCents: $(79.28) },
      { label: "4 exemptions, 1 blind, monthly, $5,000", official: false, input: st("monthly", 5000, { allowances: 4, allowances2: 1 }), expectedCents: $(190.91) },
      { label: "PFML, weekly, $1,000", official: false, input: st("weekly", 1000, {}, { line: "Massachusetts paid family and medical leave" }), expectedCents: $(4.6) },
    ],
  },
  {
    id: "MI-2026",
    jurisdiction: "MI",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Michigan Form 446, 2026 Michigan Income Tax Withholding Guide",
    url: "https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/SUW/TY2026/446_Withholding-Guide_2026.pdf",
    summary: [
      "4.25% of wages after $5,900 a year per MI-W4 exemption, plus any extra. Without an MI-W4: zero exemptions.",
      "Michigan city income tax (Detroit, Grand Rapids, Lansing, Flint and others) isn't in the app yet: payroll stops for someone who lives or works in one of those cities.",
    ],
    changes: [],
    examples: [
      { label: "2 exemptions, every 2 weeks, $2,000", official: false, input: st("biweekly", 2000, { allowances: 2 }), expectedCents: $(65.71) },
      { label: "No MI-W4, weekly, $500", official: false, input: st("weekly", 500, { onFile: false }), expectedCents: $(21.25) },
    ],
  },
  {
    id: "NJ-2026",
    jurisdiction: "NJ",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "New Jersey NJ-WT (September 2025) and Withholding Rate Tables (wages paid from October 1, 2020); NJ Department of Labor 2026 worker contribution rates",
    url: "https://www.nj.gov/treasury/taxation/pdf/withholdingtables.pdf",
    summary: [
      "Income tax: wages less the allowance value ($38.40 every 2 weeks per NJ-W4 allowance), then rate table A (single, married filing separately) or B (married filing jointly, head of household, surviving spouse), 1.5% to 11.8%. An employee may choose table C, D or E on line 3.",
      "Without an NJ-W4: Rate A with no allowances.",
      "Workers also pay: unemployment and workforce funds (UI/WF/SWF) 0.425% of the first $44,800; disability (DI) 0.19% and family leave (FLI) 0.23% of the first $171,100.",
      "The publication's examples are printed as pictures the app can't copy, so these examples are worked by hand from the tables.",
    ],
    changes: [],
    examples: [
      { label: "Single (Rate A), 2 allowances, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single", allowances: 2 }), expectedCents: $(27.04) },
      { label: "Married filing jointly (Rate B), 1 allowance, every 2 weeks, $3,000", official: false, input: st("biweekly", 3000, { status: "mfj", allowances: 1 }), expectedCents: $(65.51) },
      { label: "UI/WF/SWF, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { line: "New Jersey UI/WF/SWF" }), expectedCents: $(4.25) },
      { label: "Disability (DI), weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { line: "New Jersey disability (DI)" }), expectedCents: $(1.9) },
      { label: "Family leave (FLI), weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { line: "New Jersey family leave (FLI)" }), expectedCents: $(2.3) },
    ],
  },
  {
    id: "NC-2026",
    jurisdiction: "NC",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "North Carolina NC-30 2026 (Web 11-25), annualized method",
    url: "https://www.ncdor.gov/taxes-forms/withholding-tax/withholding-tax-forms-and-instructions/nc-30-income-tax-withholding-tables-and-instructions-employers",
    summary: [
      "Withheld at 4.09% (the 3.99% rate plus 0.1%) of yearly wages after the standard deduction and $2,500 per allowance, rounded to the whole dollar.",
      "Standard deduction: $12,750 single, married or surviving spouse; $19,125 head of household.",
    ],
    changes: [],
    examples: [{ label: "Single, 2 allowances, weekly, $450", official: true, input: st("weekly", 450, { status: "single", allowances: 2 }), expectedCents: $(4) }],
  },
  {
    id: "NY-2026",
    jurisdiction: "NY",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "New York NYS-50-T-NYS, NYS-50-T-NYC and NYS-50-T-Y (1/26), Method II exact calculation; Workers' Compensation Board 2026 paid family leave and disability rates",
    url: "https://www.tax.ny.gov/pdf/publications/withholding/nys50_t_nys.pdf",
    summary: [
      "New York State: wages less the deduction ($7,400 single, $7,950 married a year) and $1,000 per IT-2104 allowance, taxed at 3.9% to 13.49% by the Method II tables.",
      "New York City residents: also New York City tax (2.05% to 4.25%), using the IT-2104 line 2 allowances.",
      "Yonkers residents: also 16.75% of the New York State amount. People who work in Yonkers but live outside it: 0.5% of yearly pay after an exclusion.",
      "Disability (DBL): 0.5% of wages, at most 60 cents a week. Paid family leave: 0.432% of wages, at most $411.91 for the year.",
      "Very high paychecks (for example $20,722 or more a week, single) need New York's top-rate method, which isn't in the app; payroll says so instead.",
      "One printed example is left out: the married twice-a-month example uses a rate of 0.070 where the publication's own table says 0.0707 (the table gives $248.12, the example $248.11). The Yonkers monthly example is left out too: 16.75% of $3,576.63 is $599.09, printed as $599.08.",
    ],
    changes: [],
    examples: [
      { label: "Single, 3 allowances, weekly, $400", official: true, input: st("weekly", 400, { status: "single", allowances: 3 }), expectedCents: $(8.01) },
      { label: "Single, 1 allowance, twice a month, $5,000", official: true, input: st("semimonthly", 5000, { status: "single", allowances: 1 }), expectedCents: $(258.51) },
      { label: "Single, 3 allowances, monthly, $50,000", official: true, input: st("monthly", 50000, { status: "single", allowances: 3 }), expectedCents: $(3576.63) },
      { label: "Married, 4 allowances, weekly, $400", official: true, input: st("weekly", 400, { status: "married", allowances: 4 }), expectedCents: $(6.69) },
      { label: "Married, 3 allowances, monthly, $50,000", official: true, input: st("monthly", 50000, { status: "married", allowances: 3 }), expectedCents: $(3622.09) },
      { label: "New York City, single, 3 allowances, weekly, $400", official: true, input: st("weekly", 400, { status: "single", allowances2: 3, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(6.11) },
      { label: "New York City, single, 1 allowance, twice a month, $5,000", official: true, input: st("semimonthly", 5000, { status: "single", allowances2: 1, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(188.8) },
      { label: "New York City, single, 3 allowances, monthly, $50,000", official: true, input: st("monthly", 50000, { status: "single", allowances2: 3, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(2070.5) },
      { label: "New York City, married, 4 allowances, weekly, $400", official: true, input: st("weekly", 400, { status: "married", allowances2: 4, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(5.17) },
      { label: "New York City, married, 3 allowances, twice a month, $5,000", official: true, input: st("semimonthly", 5000, { status: "married", allowances2: 3, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(184.37) },
      { label: "New York City, married, 3 allowances, monthly, $50,000", official: true, input: st("monthly", 50000, { status: "married", allowances2: 3, locality: "nyc" }, { line: "New York City income tax" }), expectedCents: $(2068.73) },
      { label: "Yonkers resident, single, 3 allowances, weekly, $400", official: true, input: st("weekly", 400, { status: "single", allowances: 3, locality: "yonkers" }, { line: "Yonkers income tax" }), expectedCents: $(1.34) },
      { label: "Yonkers resident, single, 1 allowance, twice a month, $5,000", official: true, input: st("semimonthly", 5000, { status: "single", allowances: 1, locality: "yonkers" }, { line: "Yonkers income tax" }), expectedCents: $(43.3) },
      { label: "Works in Yonkers, weekly, $75", official: true, input: st("weekly", 75, { locality: "yonkers_work" }, { line: "Yonkers nonresident earnings tax" }), expectedCents: 0 },
      { label: "Works in Yonkers, weekly, $200", official: true, input: st("weekly", 200, { locality: "yonkers_work" }, { line: "Yonkers nonresident earnings tax" }), expectedCents: $(0.81) },
      { label: "Works in Yonkers, twice a month, $400", official: true, input: st("semimonthly", 400, { locality: "yonkers_work" }, { line: "Yonkers nonresident earnings tax" }), expectedCents: $(1.38) },
      { label: "Disability (DBL), weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { line: "New York disability (DBL)" }), expectedCents: $(0.6) },
      { label: "Paid family leave, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { line: "New York paid family leave" }), expectedCents: $(4.32) },
    ],
  },
  {
    id: "HI-2026",
    jurisdiction: "HI",
    year: 2026,
    revision: 1,
    added: "2026-12-05",
    source: "Hawaii Booklet A, Employer's Tax Guide (Rev. 2025), Appendix Part 1, Annualized Income Tax Withholding, for withholding January 1, 2026 and after (Hawaii Department of Taxation)",
    url: "https://files.hawaii.gov/tax/news/pubs/25BkltA.pdf",
    summary: [
      "Yearly pay less $1,144 per HW-4 allowance and a $4,350 extra lump sum allowance; then the single or married yearly rates, 1.4% to 7.9%; divided by the pay periods, to the cent.",
      "\"Married, but withhold at higher Single rate\" uses the single rates; a certified disabled person isn't subject to withholding. Hawaii has no exempt status. Without an HW-4: single with no allowances, as Booklet A requires.",
      "Booklet A also prints per-period formulas (Part 2) and tables (Part 3), which can differ from the annualized method by a cent or so; any of the three is allowed.",
    ],
    changes: [],
    examples: [
      { label: "Booklet A example: single, 3 allowances, weekly, $500", official: true, input: st("weekly", 500, { status: "single", allowances: 3 }), expectedCents: $(9.58) },
      { label: "Married, 2 allowances, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "married", allowances: 2 }), expectedCents: $(29.8) },
      { label: "No HW-4, weekly, $500", official: false, input: st("weekly", 500, { onFile: false }), expectedCents: $(13.63) },
      { label: "Single, 1 allowance, monthly, $12,000 (top rate)", official: false, input: st("monthly", 12000, { status: "single", allowances: 1 }), expectedCents: $(788.16) },
      { label: "Certified disabled person, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "disabled" }), expectedCents: 0 },
    ],
  },
  {
    id: "ID-2026",
    jurisdiction: "ID",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Idaho EPB00744 (07-23-2026), Table for Percentage Computation Method of Withholding, and the Tax Commission's Computing Withholding page",
    url: "https://tax.idaho.gov/wp-content/uploads/pubs/EPB00744/EPB00744_07-23-2026.pdf",
    summary: [
      "5.3% of pay over $619 every 2 weeks single (also head of household and \"married, but withhold at Single rate\"), $1,238 married; $310 and $619 weekly, $671 and $1,342 twice a month, $1,342 and $2,683 monthly. Rounded to the whole dollar.",
      "ID W-4 allowances are worth $0: the Idaho child tax credit has ended (Idaho Code 63-3029L).",
      "For pay dates from July 23, 2026 (the tables' date). Idaho doesn't publish the earlier 2026 tables, so earlier pay dates are refused.",
      "Without an ID W-4: the Single rate (Idaho doesn't say; this withholds the most).",
    ],
    changes: [],
    examples: [
      { label: "Single, 4 allowances, every 2 weeks, $1,212", official: true, input: st("biweekly", 1212, { status: "single", allowances: 4 }), expectedCents: $(31) },
      { label: "Married, 4 allowances, weekly, $1,000 (Idaho's annualized-method example, same answer)", official: true, input: st("weekly", 1000, { status: "married", allowances: 4 }), expectedCents: $(20) },
      { label: "Married, withhold at Single rate, twice a month, $2,000", official: false, input: st("semimonthly", 2000, { status: "married_single" }), expectedCents: $(70) },
      { label: "No ID W-4, monthly, $3,000", official: false, input: st("monthly", 3000, { onFile: false }), expectedCents: $(88) },
    ],
  },
  {
    id: "IN-2026",
    jurisdiction: "IN",
    year: 2026,
    revision: 1,
    added: "2026-12-05",
    source: "Indiana Departmental Notice #1, How to Compute Withholding for State and County Income Tax, effective October 1, 2026 (R47 / 10-26), Indiana Department of Revenue",
    url: "https://www.in.gov/dor/files/dn01.pdf",
    summary: [
      "Pay less the WH-4 deduction constants ($1,000 a year per line 5 exemption, $1,500 per line 6 and line 7 dependent, $3,000 per line 8 adopted dependent; each divided by the pay periods and rounded to the cent); then 2.95% state tax and the county's rate, each to the cent.",
      "The county is where the person lived on January 1, or, if they lived outside Indiana then, where they mainly worked. All 92 county rates are from the notice. Only Boone County changed on October 1, 2026 (to 1.71%); the app doesn't have Boone's earlier rate, so it refuses Boone pay periods that started before then.",
      "Without a WH-4: no exemptions (Indiana doesn't say; this withholds the most). Indiana has no exempt option on the WH-4.",
    ],
    changes: [],
    examples: [
      { label: "Notice example: weekly $800, 5 exemptions, 3 + 1 + 2 dependents, county 1%: state", official: true, input: st("weekly", 800, { allowances: 5, allowances2: 3, allowances3: 1, allowances4: 2, locality: "31" }), expectedCents: $(13.96) },
      { label: "Same example: county tax", official: true, input: st("weekly", 800, { allowances: 5, allowances2: 3, allowances3: 1, allowances4: 2, locality: "31" }, { line: "Indiana county income tax" }), expectedCents: $(4.73) },
      { label: "Marion County, 1 exemption, weekly, $1,000: state", official: false, input: st("weekly", 1000, { allowances: 1, locality: "49" }), expectedCents: $(28.93) },
      { label: "Same: Marion County tax (2.02%)", official: false, input: st("weekly", 1000, { allowances: 1, locality: "49" }, { line: "Indiana county income tax" }), expectedCents: $(19.81) },
      { label: "Brown County (2.5234%), 2 exemptions, monthly, $4,000: county tax", official: false, input: st("monthly", 4000, { allowances: 2, locality: "07" }, { line: "Indiana county income tax" }), expectedCents: $(96.73) },
      { label: "No WH-4, Marion County, weekly, $1,000: state", official: false, input: st("weekly", 1000, { onFile: false, locality: "49" }), expectedCents: $(29.5) },
    ],
  },
  {
    id: "KS-2026",
    jurisdiction: "KS",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Kansas KW-100 Withholding Tax Guide (Rev. 10-24) and Tables for Percentage Method of Kansas Withholding, for wages paid on and after July 1, 2024 (still the current tables on ksrevenue.gov)",
    url: "https://www.ksrevenue.gov/pdf/whrates.pdf",
    summary: [
      "Pay less the K-4 allowances: the first allowance (the first two at the Joint rate) is $9,160 a year, each one after that $2,320. Then 5.2% and 5.58% brackets, Single (including head of household) or Married. Rounded to the whole dollar.",
      "KW-100 explains the allowances in words (and a picture); the app counts them as Kansas's printed wage bracket tables do, and the hand-worked examples match those tables.",
      "Without a K-4: Single rate, no allowances (as Kansas requires).",
      "Kansas hasn't changed these tables since July 2024. Check ksrevenue.gov for newer ones each year.",
    ],
    changes: [],
    examples: [
      { label: "Joint, 3 allowances, twice a month, $2,000 (KW-100 example, $41.44 rounded)", official: true, input: st("semimonthly", 2000, { status: "joint", allowances: 3 }), expectedCents: $(41) },
      { label: "Single, no allowances, weekly, $620 (weekly table, $615 to $625 row)", official: false, input: st("weekly", 620, { status: "single" }), expectedCents: $(29) },
      { label: "Single, 1 allowance, weekly, $620", official: false, input: st("weekly", 620, { status: "single", allowances: 1 }), expectedCents: $(19) },
      { label: "Single, 3 allowances, weekly, $620", official: false, input: st("weekly", 620, { status: "single", allowances: 3 }), expectedCents: $(15) },
      { label: "Joint, 1 allowance, weekly, $1,170 (weekly table, $1,160 to $1,180 row)", official: false, input: st("weekly", 1170, { status: "joint", allowances: 1 }), expectedCents: $(43) },
      { label: "Joint, 3 allowances, weekly, $1,170", official: false, input: st("weekly", 1170, { status: "joint", allowances: 3 }), expectedCents: $(32) },
      { label: "No K-4, weekly, $620", official: false, input: st("weekly", 620, { onFile: false }), expectedCents: $(29) },
    ],
  },
  {
    id: "ND-2026",
    jurisdiction: "ND",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "North Dakota Income Tax Withholding Rates and Instructions, 2026 calendar year (Office of State Tax Commissioner)",
    url: "https://www.tax.nd.gov/sites/www/files/documents/forms/individual/2026-iit/2026-income-tax-withholding-rates-booklet.pdf",
    summary: [
      "2020 and later federal W-4s: yearly pay by the W-4's filing status; 1.95% over $57,625 single ($57,500 married filing jointly, $78,475 head of household), 2.5% from $258,450 ($168,525; $289,675); divided by the pay periods.",
      "Older W-4s: pay less $97 a week (or $194 every 2 weeks) per allowance, then the booklet's single or married tables.",
      "Rounded to the whole dollar. No separate state form, no extra amount; without a W-4, single.",
      "Left out: the booklet's 2020-and-later example ($1,800 weekly single: $734 a year, $14). With the booklet's own 2026 table it is $701.51 and $13; $734 fits a $55,975 threshold, an earlier year's. Its 2026 weekly wage table ($14 for $1,800 to $1,825) agrees with the 2026 numbers, as the examples below show.",
    ],
    changes: [],
    examples: [
      { label: "Older W-4, single, 2 allowances, weekly, $1,800", official: true, input: st("weekly", 1800, {}, { federal: { form: "2019", allowances: 2 } }), expectedCents: $(10) },
      { label: "Single, weekly, $1,810 (2026 weekly table, $1,800 to $1,825 row: $14)", official: false, input: st("weekly", 1810), expectedCents: $(14) },
      { label: "Head of household, weekly, $1,810 (same row: $6)", official: false, input: st("weekly", 1810, {}, { federal: { filingStatus: "head" } }), expectedCents: $(6) },
      { label: "Married filing jointly, weekly, $1,810 (same row: $14)", official: false, input: st("weekly", 1810, {}, { federal: { filingStatus: "married" } }), expectedCents: $(14) },
    ],
  },
  {
    id: "VT-2026",
    jurisdiction: "VT",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Vermont GB-1210-2026, 2026 Income Tax Withholding Instructions, Tables, and Charts (effective January 1, 2026), percentage method",
    url: "https://tax.vermont.gov/sites/tax/files/documents/GB-1210-2026.pdf",
    summary: [
      "Pay less $103.85 a week ($207.69 every 2 weeks, $225 twice a month, $450 a month) per W-4VT allowance; then 3.35%, 6.60%, 7.60% and 8.75% brackets, single or married.",
      "Married/civil union filing jointly uses the married table. Filing separately and \"married, but withhold at higher single rate\" use the single table (Vermont's tables don't say for filing separately; the single table withholds more).",
      "Without a W-4VT: the federal W-4 (married filing jointly: married table; older W-4 allowances), plus 30% of the federal extra withholding, as GB-1210 says.",
      "The 0.44% Child Care Contribution is a separate tax on the business and isn't figured here.",
    ],
    changes: [],
    examples: [
      { label: "Married, 2 allowances, weekly, $1,800", official: true, input: st("weekly", 1800, { status: "mfj", allowances: 2 }), expectedCents: $(45.77) },
      { label: "Single, 1 allowance, weekly, $1,200", official: false, input: st("weekly", 1200, { status: "single", allowances: 1 }), expectedCents: $(35.68) },
      { label: "Married, 2 allowances, monthly, $5,000", official: false, input: st("monthly", 5000, { status: "mfj", allowances: 2 }), expectedCents: $(104.49) },
      { label: "No W-4VT, federal married with $10 extra, weekly, $1,800", official: false, input: st("weekly", 1800, { onFile: false }, { federal: { filingStatus: "married", extraCents: $(10) } }), expectedCents: $(55.73) },
    ],
  },
  {
    id: "CT-2026",
    jurisdiction: "CT",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Connecticut IP 2026(1), Connecticut Employer's Tax Guide, Circular CT, including TPG-211, 2026 Withholding Calculation Rules (Rev. 12/25)",
    url: "https://portal.ct.gov/-/media/drs/publications/pubsip/2026/ip-2026-1.pdf",
    summary: [
      "TPG-211's calculation rules on yearly pay, by the CT-W4 withholding code (A, B, C, D or F): personal exemption (Table A), tax at 2% to 6.99% (Table B), the 2% phase-out add-back (Table C), recapture (Table D), less the personal tax credit (Table E); divided by the pay periods.",
      "Without a CT-W4: a flat 6.99% with no exemption, as Connecticut requires. Code E (no withholding) is entered as exempt.",
      "Connecticut's printed tables are these rules worked at the middle of each pay line; the app works them on the actual pay, so a paycheck can differ from the table by a few cents. Connecticut allows either. Every line of Tables A, C and D was checked against the publication.",
      "Not in the app: a reduction asked for on CT-W4 line 3 (the app withholds the full amount). 2026's rules and tables are unchanged from 2025.",
    ],
    changes: [],
    examples: [
      { label: "Code A, weekly, table line $990 to $1,000 (Circular CT example 9: $39.97), at its middle, $995", official: true, input: st("weekly", 995, { status: "A" }), expectedCents: $(39.97) },
      { label: "Code B, every 2 weeks, $2,288 (Circular CT example 10: $78.82 for pay of $2,300, table line middle)", official: true, input: st("biweekly", 2288, { status: "B" }), expectedCents: $(78.82) },
      { label: "Code F, weekly, table line $692 to $701 (Circular CT example 8: $17.65), at its middle, $696.50", official: true, input: st("weekly", 696.5, { status: "F" }), expectedCents: $(17.65) },
      { label: "Code A, weekly, table line $711 to $721 ($24.67), at $716", official: true, input: st("weekly", 716, { status: "A" }), expectedCents: $(24.67) },
      { label: "Code B, same line ($6.87)", official: true, input: st("weekly", 716, { status: "B" }), expectedCents: $(6.87) },
      { label: "Code C, same line ($3.31)", official: true, input: st("weekly", 716, { status: "C" }), expectedCents: $(3.31) },
      { label: "Code D, same line ($27.41)", official: true, input: st("weekly", 716, { status: "D" }), expectedCents: $(27.41) },
      { label: "No CT-W4, weekly, $1,000 (6.99%)", official: false, input: st("weekly", 1000, { onFile: false }), expectedCents: $(69.9) },
    ],
  },
  {
    id: "WV-2026",
    jurisdiction: "WV",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "West Virginia IT-100.2A, Tables for Percentage Method of Withholding (March 2026), after SB 392's 2026 rate cut",
    url: "https://tax.wv.gov/Documents/Withholding/it100.2a.pdf",
    summary: [
      "Pay less $76.92 every 2 weeks ($38.46 weekly, $83.33 twice a month, $166.67 monthly) per IT-104 exemption; then 2.11%, 2.81%, 3.16%, 4.22% and 4.58% brackets.",
      "Two tables: \"two earners/two or more jobs\" (the default) and the lower \"optional one earner/one job\" for an employee who checks IT-104 line 5.",
      "These tables carry the 5% rate cut West Virginia passed in March 2026, retroactive to January 1, 2026. Without an IT-104: zero exemptions, two-earner table (West Virginia doesn't say; this withholds the most).",
      "West Virginia prints no worked example; these match its 2026 wage bracket tables (IT-100.2B).",
    ],
    changes: [],
    examples: [
      { label: "Two earners, no exemptions, every 2 weeks, $810 (IT-100.2B $800 to $820 line: $21)", official: false, input: st("biweekly", 810, { status: "two" }), expectedCents: $(21.03) },
      { label: "Two earners, 1 exemption, every 2 weeks, $810 (same line: $19)", official: false, input: st("biweekly", 810, { status: "two", allowances: 1 }), expectedCents: $(18.6) },
      { label: "Two earners, 2 exemptions, every 2 weeks, $810 (same line: $16)", official: false, input: st("biweekly", 810, { status: "two", allowances: 2 }), expectedCents: $(16.41) },
      { label: "One earner, 1 exemption, monthly, $4,000", official: false, input: st("monthly", 4000, { status: "one", allowances: 1 }), expectedCents: $(113.31) },
    ],
  },
  {
    id: "WI-2026",
    jurisdiction: "WI",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Wisconsin Publication W-166, Withholding Tax Guide (1/26), alternate method of withholding Wisconsin income tax",
    url: "https://www.revenue.wi.gov/DOR%20Publications/pb166.pdf",
    summary: [
      "Yearly pay less a deduction that shrinks as pay rises ($6,702 single, $9,461 married, down to $0) and $400 per WT-4 exemption; then 3.54%, 4.65%, 5.30% and 7.65% brackets; divided by the pay periods.",
      "Without a WT-4: zero exemptions (as W-166 says), at the Single rate.",
      "These tables have applied since January 1, 2022; W-166 (1/26) is the current guide.",
    ],
    changes: [],
    examples: [
      { label: "Single, 1 exemption, weekly, $350", official: true, input: st("weekly", 350, { status: "single", allowances: 1 }), expectedCents: $(7.59) },
      { label: "Single, 3 exemptions, weekly, $500", official: true, input: st("weekly", 500, { status: "single", allowances: 3 }), expectedCents: $(14.34) },
      { label: "Married, 3 exemptions, every 2 weeks, $1,000", official: true, input: st("biweekly", 1000, { status: "married", allowances: 3 }), expectedCents: $(22.08) },
    ],
  },
  {
    id: "NM-2026",
    jurisdiction: "NM",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "New Mexico FYI-104 (Rev. 11/2025), New Mexico Withholding Tax, effective January 1, 2026: Tables for Percentage Method of Withholding",
    url: "https://realfile.tax.newmexico.gov/FYI-104.pdf",
    summary: [
      "By pay period and filing status (single or married filing separately, married filing jointly, head of household), from the W-4 (or a New Mexico copy of it): nothing up to $310 every 2 weeks single ($619 married, $464 head of household), then 1.5% rising to 5.9%, using the publication's own brackets.",
      "The twice-a-month table says \"Not over $304\" ($608 married, $456 head of household) but its first bracket starts at $335 ($671, $503), which is the yearly amount divided by 24. The app uses the bracket starts.",
      "Its yearly table, divided by the pay periods, comes out a few cents different from the period tables; the app uses the period tables, as FYI-104's example does.",
    ],
    changes: [],
    examples: [
      { label: "Married, weekly, $1,000, plus $20 extra", official: true, input: st("weekly", 1000, { status: "married", extraCents: $(20) }), expectedCents: $(41.8) },
      { label: "Married on the federal W-4, no New Mexico copy, weekly, $1,000", official: true, input: st("weekly", 1000, { onFile: false }, { federal: { filingStatus: "married" } }), expectedCents: $(21.8) },
      { label: "Single, every 2 weeks, $1,500", official: false, input: st("biweekly", 1500, { status: "single" }), expectedCents: $(40.63) },
      { label: "Head of household, monthly, $3,000", official: false, input: st("monthly", 3000, { status: "head" }), expectedCents: $(52.45) },
      { label: "Single, twice a month, $320 (under the $335 bracket start)", official: false, input: st("semimonthly", 320, { status: "single" }), expectedCents: 0 },
    ],
  },
  {
    id: "MN-2026",
    jurisdiction: "MN",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Minnesota 2026 Minnesota Income Tax Withholding Instruction Booklet and Tax Tables (Minnesota Department of Revenue), computer formula",
    url: "https://www.revenue.state.mn.us/sites/default/files/2025-12/wh-inst-26.pdf",
    summary: [
      "Yearly pay less $5,300 per W-4MN allowance; then 5.35% over $4,700 single ($14,700 married), 6.80%, 7.85% and 9.85% brackets; divided by the pay periods and rounded to the whole dollar, as the booklet's tables are.",
      "\"Married, but withhold at higher Single rate\" uses the single schedule. Without a W-4MN: Single, zero allowances (as Minnesota requires).",
      "The booklet prints no worked example, so these were worked by hand and match its 2026 weekly tables.",
      "Minnesota Paid Leave isn't part of this set: the app doesn't figure its premiums or take an employee share out of pay yet.",
    ],
    changes: [],
    examples: [
      { label: "Single, no allowances, weekly, $805 (2026 weekly table, $800 to $810 row: $39)", official: false, input: st("weekly", 805, { status: "single" }), expectedCents: $(39) },
      { label: "Single, 1 allowance, weekly, $805 (same row: $33)", official: false, input: st("weekly", 805, { status: "single", allowances: 1 }), expectedCents: $(33) },
      { label: "Single, 2 allowances, weekly, $805 (same row: $27)", official: false, input: st("weekly", 805, { status: "single", allowances: 2 }), expectedCents: $(27) },
      { label: "Single, no allowances, weekly, $1,005 ($1,000 to $1,010 row: $53)", official: false, input: st("weekly", 1005, { status: "single" }), expectedCents: $(53) },
      { label: "Married, no allowances, weekly, $1,205 (married weekly table, $1,200 to $1,210 row: $49)", official: false, input: st("weekly", 1205, { status: "married" }), expectedCents: $(49) },
      { label: "Married, 2 allowances, weekly, $1,205 (same row: $38)", official: false, input: st("weekly", 1205, { status: "married", allowances: 2 }), expectedCents: $(38) },
    ],
  },
  {
    id: "LA-2026",
    jurisdiction: "LA",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Louisiana R-1306 (1/26), Louisiana Withholding Tables and Formulas, effective on or after January 1, 2026 (Louisiana Department of Revenue), computer formula method",
    url: "https://dam.ldr.la.gov/taxforms/1306-1-26.pdf",
    summary: [
      "3.09% of pay less the L-4 standard deduction for the pay period: none (0), $12,875 a year (1: single or married filing separately) or $25,750 (2: married filing jointly, qualifying surviving spouse, head of household). The deduction per period is rounded to the cent, as the examples show.",
      "Line 7 of the L-4 can raise or lower the amount each pay period, never below zero. Without an L-4: no standard deduction, as the L-4 says.",
      "The wage bracket instructions say employees claiming \"2\" use column 1; that's a misprint, since the tables' column 2 is the one that matches the formula for \"2\".",
    ],
    changes: [],
    examples: [
      { label: "Example 1: claims 1, weekly, $700", official: true, input: st("weekly", 700, { status: "single" }), expectedCents: $(13.98) },
      { label: "Example 2: claims 2, every 2 weeks, $4,600", official: true, input: st("biweekly", 4600, { status: "married" }), expectedCents: $(111.54) },
      { label: "Weekly table, $690.01 to $710 line, column 0", official: true, input: st("weekly", 700, { status: "none" }), expectedCents: $(21.63) },
      { label: "Weekly table, $690.01 to $710 line, column 2", official: true, input: st("weekly", 700, { status: "married" }), expectedCents: $(6.33) },
      { label: "No L-4, weekly, $700", official: false, input: st("weekly", 700, { onFile: false }), expectedCents: $(21.63) },
      { label: "Claims 1, weekly, $700, line 7 decrease of $5", official: false, input: st("weekly", 700, { status: "single", allowanceCents: $(5) }), expectedCents: $(8.98) },
    ],
  },
  {
    id: "MO-2026",
    jurisdiction: "MO",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Missouri 2026 Withholding Tax Formula (Missouri Department of Revenue; also in Form 4282, Employer's Tax Guide, 2026)",
    url: "https://dor.mo.gov/forms/Withholding%20Formula_2026.pdf",
    summary: [
      "Yearly pay less the standard deduction ($16,100 single, married with a working spouse, or married filing separately; $32,200 married with a spouse who doesn't work; $24,150 head of household); then 0% on the first $1,348 and 2% to 4.5% on each next $1,348, and 4.7% over $9,436; divided by the pay periods and rounded to the whole dollar.",
      "The tax on each $1,348 band is rounded to the dollar, as the formula's example does ($263 up to $9,436).",
      "Line 3 of the MO W-4 (reduced withholding): only that amount is withheld, unless it's more than the pay. Without a MO W-4: the single rate, as the Employer's Tax Guide says.",
    ],
    changes: [],
    examples: [
      { label: "Formula example: married, spouse works, $35,000 a year paid monthly ($2,916.67)", official: true, input: st("monthly", 2916.67, { status: "single" }), expectedCents: $(59) },
      { label: "Single, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }), expectedCents: $(29) },
      { label: "Head of household, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "head" }), expectedCents: $(22) },
      { label: "Married, spouse does not work, every 2 weeks, $2,000", official: false, input: st("biweekly", 2000, { status: "married" }), expectedCents: $(29) },
      { label: "Single, monthly, $1,500 (first 2% band)", official: false, input: st("monthly", 1500, { status: "single" }), expectedCents: $(1) },
      { label: "Single, weekly, $1,000, line 3 says $15", official: false, input: st("weekly", 1000, { status: "single", allowanceCents: $(15) }), expectedCents: $(15) },
      { label: "No MO W-4, weekly, $1,000", official: false, input: st("weekly", 1000, { onFile: false }), expectedCents: $(29) },
    ],
  },
  {
    id: "MT-2026",
    jurisdiction: "MT",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Montana Employer and Information Agent Guide with Montana Withholding Tax Tables (V4 November 2025), Montana Withholding Tax Formula (Montana Department of Revenue)",
    url: "https://revenuefiles.mt.gov/files/Forms/Montana_Employer_and_Information_Agent_Guide_with_Tax_Tables.pdf",
    summary: [
      "4.7% of pay over the federal standard deduction for the period (for example $310 a week single, $619 married filing jointly, $464 head of household), and 5.65% over the next step; rounded to the whole dollar.",
      "MW-4 line 2 (married, both spouses working) uses the single tables. Line 4 (specified withholding): only that amount is withheld. Without an MW-4: single, as Montana says.",
      "The guide says amounts are \"rounded up to the nearest dollar\", but all nine of its examples round to the nearest dollar (for example $33.09 to $33), so the app does that. Its printed wage tables use the top of each wage range and come out a little higher.",
    ],
    changes: [],
    examples: [
      { label: "1a example 1: twice a month, $1,375", official: true, input: st("semimonthly", 1375, { status: "single" }), expectedCents: $(33) },
      { label: "Line 2 example 2: every 2 weeks, $2,950", official: true, input: st("biweekly", 2950, { status: "both" }), expectedCents: $(114) },
      { label: "1a example 3: weekly, $475", official: true, input: st("weekly", 475, { status: "single" }), expectedCents: $(8) },
      { label: "1b example 1: twice a month, $1,375", official: true, input: st("semimonthly", 1375, { status: "mfj" }), expectedCents: $(2) },
      { label: "1b example 2: every 2 weeks, $5,950", official: true, input: st("biweekly", 5950, { status: "mfj" }), expectedCents: $(232) },
      { label: "1b example 3: weekly, $725", official: true, input: st("weekly", 725, { status: "mfj" }), expectedCents: $(5) },
      { label: "1c example 1: twice a month, $1,375", official: true, input: st("semimonthly", 1375, { status: "head" }), expectedCents: $(17) },
      { label: "1c example 2: every 2 weeks, $4,950", official: true, input: st("biweekly", 4950, { status: "head" }), expectedCents: $(201) },
      { label: "1c example 3: weekly, $575", official: true, input: st("weekly", 575, { status: "head" }), expectedCents: $(5) },
      { label: "No MW-4, monthly, $3,000", official: false, input: st("monthly", 3000, { onFile: false }), expectedCents: $(78) },
      { label: "Line 4 says $50, monthly, $3,000", official: false, input: st("monthly", 3000, { status: "single", allowanceCents: $(50) }), expectedCents: $(50) },
    ],
  },
  {
    id: "NE-2026",
    jurisdiction: "NE",
    year: 2026,
    revision: 1,
    added: "2026-12-04",
    source: "Nebraska Circular EN, 2026 (8-429-1998 Rev. 11-2025), percentage method tables (Nebraska Department of Revenue)",
    url: "https://revenue.nebraska.gov/sites/default/files/doc/business/Cir_En_2025/2026cir_en_whole.pdf",
    summary: [
      "Pay less $46.92 a week per W-4N allowance ($93.85 every 2 weeks, $101.67 twice a month, $203.33 a month); then the single or married table for the pay period, 2.26% to 4.60%; to the cent.",
      "Without a W-4N: single with no allowances, unless the federal W-4 is from before 2020 (then its marital status and allowances), as the Circular says.",
      "The Circular prints no worked example; these are lines of its wage bracket tables, which match the percentage method at the middle of each line.",
      "Not in the app yet: businesses with more than 24 employees must withhold at least 1.5% of wages unless the employee documents a lower amount.",
    ],
    changes: [],
    examples: [
      { label: "Single weekly table, $190 to $200 line, 0 allowances", official: true, input: st("weekly", 195, { status: "single" }), expectedCents: $(3.55) },
      { label: "Same line, 1 allowance", official: true, input: st("weekly", 195, { status: "single", allowances: 1 }), expectedCents: $(2.03) },
      { label: "Single $190 to $200 line, 2 allowances", official: true, input: st("weekly", 195, { status: "single", allowances: 2 }), expectedCents: $(0.79) },
      { label: "Single weekly table, $800 to $810 line, 3 allowances", official: true, input: st("weekly", 805, { status: "single", allowances: 3 }), expectedCents: $(21.17) },
      { label: "Married weekly table, $645 to $655 line, 0 allowances", official: true, input: st("weekly", 650, { status: "married" }), expectedCents: $(15.23) },
      { label: "Married $645 to $655 line, 2 allowances", official: true, input: st("weekly", 650, { status: "married", allowances: 2 }), expectedCents: $(11.94) },
      { label: "Single monthly table, $690 to $710 line, 1 allowance", official: true, input: st("monthly", 700, { status: "single", allowances: 1 }), expectedCents: $(4.76) },
      { label: "No W-4N (2020 or later federal W-4, married), weekly, $805", official: false, input: st("weekly", 805, { onFile: false }, { federal: { form: "2020", filingStatus: "married" } }), expectedCents: $(27.33) },
    ],
  },
  {
    id: "NE-2027",
    jurisdiction: "NE",
    year: 2027,
    revision: 1,
    added: "2026-12-04",
    source: "Nebraska Circular EN, 2027 (8-429-1998 Rev. 8-2026), percentage method tables (Nebraska Department of Revenue)",
    url: "https://revenue.nebraska.gov/sites/default/files/doc/business/Cir_En_2026/2027cir_en_whole.pdf",
    summary: [
      "Pay less $48.27 a week per W-4N allowance ($96.54 every 2 weeks, $104.58 twice a month, $209.17 a month); then the single or married table for the pay period, 2.26% to 4.03%; to the cent.",
      "Same rules as 2026 otherwise, including the 1.5% minimum for businesses with more than 24 employees, which isn't in the app yet.",
    ],
    changes: [
      "Top rates lowered: the four highest brackets go from 4.21%, 4.35%, 4.48% and 4.60% to 3.69%, 3.81%, 3.93% and 4.03%.",
      "Allowance and bracket amounts raised for inflation (weekly allowance $46.92 to $48.27).",
    ],
    examples: [
      { label: "Single weekly table, $800 to $810 line, 0 allowances", official: true, input: st("weekly", 805, { status: "single" }), expectedCents: $(25.09) },
      { label: "Same line, 1 allowance", official: true, input: st("weekly", 805, { status: "single", allowances: 1 }), expectedCents: $(23.24) },
      { label: "Married weekly table, $645 to $655 line, 0 allowances", official: true, input: st("weekly", 650, { status: "married" }), expectedCents: $(14.83) },
      { label: "Same line, 2 allowances", official: true, input: st("weekly", 650, { status: "married", allowances: 2 }), expectedCents: $(11.68) },
    ],
  },
  {
    id: "MS-2026",
    jurisdiction: "MS",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Mississippi Computer Payroll Accounting, for periods in 2026 (revised 8/13/25), checked against the 2026 weekly withholding tables",
    url: "https://www.dor.ms.gov/sites/default/files/business/Computer%20Payroll%20Flowchart%20-%20updated%208-13-25.pdf",
    summary: [
      "Yearly pay less the Form 89-350 exemption and a standard deduction ($2,300 single or married with both spouses working, $3,400 head of family, $4,600 married with one spouse working); 4% of what's over $10,000; divided by the pay periods and rounded to the whole dollar.",
      "Without a Form 89-350: single with no exemption (Mississippi doesn't say; this withholds the most).",
      "Mississippi prints no worked example, so these were worked by hand and match its 2026 weekly table's $600 to $610 row. One difference: that table for married, both spouses working, uses $4,600 where the payroll formula says $2,300. The app follows the formula, which withholds about $2 a week more.",
    ],
    changes: [],
    examples: [
      { label: "Single, no exemption, weekly, $605", official: false, input: st("weekly", 605, { status: "single" }), expectedCents: $(15) },
      { label: "Single, $6,000 exemption, weekly, $605", official: false, input: st("weekly", 605, { status: "single", allowanceCents: $(6000) }), expectedCents: $(10) },
      { label: "Head of family, no exemption, weekly, $605", official: false, input: st("weekly", 605, { status: "head" }), expectedCents: $(14) },
      { label: "Married, spouse not employed, no exemption, weekly, $605", official: false, input: st("weekly", 605, { status: "married" }), expectedCents: $(13) },
      { label: "Married, spouse employed, $6,000 exemption, $5 extra, every 2 weeks, $2,000", official: false, input: st("biweekly", 2000, { status: "married_both", allowanceCents: $(6000), extraCents: $(5) }), expectedCents: $(57) },
    ],
  },
  {
    id: "OK-2026",
    jurisdiction: "OK",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Oklahoma Packet OW-2, Income Tax Withholding Tables, effective January 1, 2026 (revised 11-2025), percentage formula",
    url: "https://oklahoma.gov/content/dam/ok/en/tax/documents/resources/publications/businesses/withholding-tables/WHTables-2026.pdf",
    summary: [
      "Pay less $1,000 a year per OK-W-4 allowance ($38.46 every 2 weeks), then 2.5%, 3.5% and 4.5% brackets for single (also \"married, but withhold at higher Single rate\") or married. Rounded to the whole dollar.",
      "Without an OK-W-4: single with zero allowances (Oklahoma doesn't say; this withholds the most).",
    ],
    changes: [],
    examples: [
      { label: "Married, 2 allowances, twice a month, $1,825", official: true, input: st("semimonthly", 1825, { status: "married", allowances: 2 }), expectedCents: $(37) },
      { label: "Single, 1 allowance, every 2 weeks, $1,000", official: false, input: st("biweekly", 1000, { status: "single", allowances: 1 }), expectedCents: $(24) },
      { label: "Married at the Single rate, 3 allowances, monthly, $3,000", official: false, input: st("monthly", 3000, { status: "married_single", allowances: 3 }), expectedCents: $(82) },
      { label: "No OK-W-4, weekly, $500", official: false, input: st("weekly", 500, { onFile: false }), expectedCents: $(13) },
    ],
  },
  {
    id: "OK-2027",
    jurisdiction: "OK",
    year: 2027,
    revision: 1,
    added: "2026-12-03",
    carriedFrom: "OK-2026",
    source: "Oklahoma Packet OW-2, Income Tax Withholding Tables, effective January 1, 2027 (revised 11-2026)",
    url: "https://oklahoma.gov/content/dam/ok/en/tax/documents/resources/publications/businesses/withholding-tables/WHTables-2027.pdf",
    summary: ["Oklahoma's 2027 tables are the same as 2026's, word for word apart from the dates, so 2027 uses the 2026 numbers."],
    changes: [],
    examples: [
      { label: "Married, 2 allowances, twice a month, $1,825", official: true, input: st("semimonthly", 1825, { status: "married", allowances: 2 }), expectedCents: $(37) },
      { label: "Single, 1 allowance, every 2 weeks, $1,000", official: false, input: st("biweekly", 1000, { status: "single", allowances: 1 }), expectedCents: $(24) },
    ],
  },
  {
    id: "OR-2026",
    jurisdiction: "OR",
    year: 2026,
    revision: 1,
    added: "2026-12-05",
    source: "Oregon Withholding Tax Formulas 150-206-436 (Rev. 12-31-25), effective January 1, 2026 (Oregon Department of Revenue); 2026 Oregon Combined Payroll Tax Report instructions (statewide transit tax); Oregon Employment Department and Paid Leave Oregon (2026 contribution rate)",
    url: "https://www.oregon.gov/dor/forms/FormsPubs/withholding-tax-formulas_206-436_2026.pdf",
    summary: [
      "Yearly pay less the federal income tax withheld (at most $8,750; less for single pay over $125,000 and married over $250,000, none from $145,000 and $290,000) and the standard deduction ($2,910 single, $5,820 married or single with 3 or more allowances); then Oregon's formula (4.75% to 9.9%) less $263 per allowance; divided by the pay periods and rounded to the dollar, as the examples are.",
      "No allowances for single pay over $100,000 or married over $200,000, or for more than 10 allowances (then single). Without an OR-W-4: a federal W-4 from before 2020; with none, 8% of wages.",
      "Also taken out of every Oregon paycheck: the statewide transit tax, 0.1% of wages, and the employee's Paid Leave Oregon share, 0.6% (60% of the 1% rate) on wages up to $184,500 a year.",
      "The booklet's Example 1 opens with last year's numbers ($21,165 and $1,798) but works it out with 2026's ($21,090 and $1,789); the examples here use the worked-out lines.",
    ],
    changes: [],
    examples: [
      { label: "Example 2: single, 0 allowances, $25,000 a year, $1,000 federal withheld, monthly", official: true, input: st("monthly", 2083.33, { status: "single" }, { federalTaxCents: $(83.33) }), expectedCents: $(149) },
      { label: "Example 2, twice a month", official: true, input: st("semimonthly", 1041.67, { status: "single" }, { federalTaxCents: $(41.67) }), expectedCents: $(75) },
      { label: "Example 2, every 2 weeks", official: true, input: st("biweekly", 961.54, { status: "single" }, { federalTaxCents: $(38.46) }), expectedCents: $(69) },
      { label: "Example 2, weekly", official: true, input: st("weekly", 480.77, { status: "single" }, { federalTaxCents: $(19.23) }), expectedCents: $(34) },
      { label: "Single, 1 allowance, weekly, $1,000, $100 federal withheld", official: false, input: st("weekly", 1000, { status: "single", allowances: 1 }, { federalTaxCents: $(100) }), expectedCents: $(63) },
      { label: "Married, 2 allowances, every 2 weeks, $3,000, $200 federal withheld", official: false, input: st("biweekly", 3000, { status: "married", allowances: 2 }, { federalTaxCents: $(200) }), expectedCents: $(181) },
      { label: "Single, 3 allowances (married brackets), weekly, $600, $30 federal withheld", official: false, input: st("weekly", 600, { status: "single", allowances: 3 }, { federalTaxCents: $(30) }), expectedCents: $(18) },
      { label: "Single, 1 allowance, monthly, $12,000, $2,000 federal withheld (phase-out, no allowance)", official: false, input: st("monthly", 12000, { status: "single", allowances: 1 }, { federalTaxCents: $(2000) }), expectedCents: $(1003) },
      { label: "No OR-W-4 and a 2020 or later federal W-4, weekly, $1,000 (8%)", official: false, input: st("weekly", 1000, { onFile: false }), expectedCents: $(80) },
      { label: "Statewide transit tax, weekly, $1,000", official: false, input: st("weekly", 1000, { status: "single" }, { federalTaxCents: $(100), line: "Oregon statewide transit tax" }), expectedCents: $(1) },
      { label: "Paid Leave Oregon, weekly, $1,000 (the state's own $6 example)", official: true, input: st("weekly", 1000, { status: "single" }, { federalTaxCents: $(100), line: "Paid Leave Oregon" }), expectedCents: $(6) },
    ],
  },
  {
    id: "SC-2026",
    jurisdiction: "SC",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "South Carolina WH-1603F, Formula for Computing South Carolina 2026 Withholding Tax (Rev. 11/4/25)",
    url: "https://dor.sc.gov/sites/dor/files/forms/WH1603F_2026.pdf",
    summary: [
      "Yearly pay less $5,000 per SC W-4 allowance and, with 1 or more allowances, a standard deduction of 10% of pay (at most $7,500).",
      "0% up to $3,640; 3% less $109.20 up to $18,230; 6% less $656.10 above. Divided by the pay periods.",
      "Without an SC W-4: zero allowances (South Carolina doesn't say; this withholds the most).",
    ],
    changes: [],
    examples: [
      { label: "3 allowances, weekly, $750", official: true, input: st("weekly", 750, { allowances: 3 }), expectedCents: $(10.58) },
      { label: "No allowances, every 2 weeks, $1,500", official: false, input: st("biweekly", 1500), expectedCents: $(64.77) },
      { label: "1 allowance, monthly, $1,000", official: false, input: st("monthly", 1000, { allowances: 1 }), expectedCents: $(5.4) },
    ],
  },
  {
    id: "SC-2027",
    jurisdiction: "SC",
    year: 2027,
    revision: 1,
    added: "2026-12-03",
    source: "South Carolina WH-1603F, Formula for Computing South Carolina 2027 Withholding Tax (Rev. 10/28/26)",
    url: "https://dor.sc.gov/sites/dor/files/forms/WH1603F_2027.pdf",
    summary: [
      "Yearly pay less $2,250 per SC W-4 allowance and, with 1 or more allowances, the SC income adjusted deduction (SCIAD): 10% of pay, at most $3,750.",
      "1.99% up to $19,000; 5.21% less $611.80 above. Divided by the pay periods.",
    ],
    changes: [
      "Allowance down from $5,000 to $2,250; the 10% deduction capped at $3,750 instead of $7,500.",
      "Rates: 1.99% from the first dollar and 5.21% from $19,000, replacing 0%, 3% and 6%.",
    ],
    examples: [
      { label: "3 allowances, weekly, $1,000", official: true, input: st("weekly", 1000, { allowances: 3 }), expectedCents: $(29.81) },
      { label: "No allowances, monthly, $1,500", official: false, input: st("monthly", 1500), expectedCents: $(29.85) },
      { label: "1 allowance, weekly, $800", official: false, input: st("weekly", 800, { allowances: 1 }), expectedCents: $(23.9) },
    ],
  },
  {
    id: "UT-2026",
    jurisdiction: "UT",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Utah Publication 14 (Rev. 4/25 for pay periods starting before June 1, 2026; Rev. 4/26 from June 1, 2026)",
    url: "https://files.tax.utah.gov/tax/forms/pubs/pub-14.pdf",
    summary: [
      "4.45% of wages (4.5% for pay periods starting before June 1, 2026), less a base allowance that shrinks by 1.3% of wages over a threshold. Whole dollars.",
      "Uses the federal W-4's filing status; Utah has no form of its own.",
    ],
    changes: [],
    examples: [
      { label: "Single, weekly, $400", official: true, input: st("weekly", 400), expectedCents: $(12) },
      { label: "Single, every 2 weeks, $2,600", official: true, input: st("biweekly", 2600), expectedCents: $(116) },
      { label: "Married, twice a month, $1,200", official: true, input: st("semimonthly", 1200, {}, { federal: { filingStatus: "married" } }), expectedCents: $(18) },
      { label: "Married, monthly, $7,800", official: true, input: st("monthly", 7800, {}, { federal: { filingStatus: "married" } }), expectedCents: $(347) },
      { label: "Single, every 2 weeks, $2,600, period starting May 16, 2026 (older schedule)", official: false, input: st("biweekly", 2600, {}, { payDate: "2026-05-29", periodStart: "2026-05-16" }), expectedCents: $(117) },
    ],
  },  {
    id: "VA-2026",
    jurisdiction: "VA",
    year: 2026,
    revision: 1,
    added: "2026-12-03",
    source: "Virginia Employer Withholding Instructions (2614086 Rev. 10/26), formula for computing tax to be withheld",
    url: "https://www.tax.virginia.gov/sites/default/files/vatax-pdf/employer-withholding-instructions.pdf",
    summary: [
      "Yearly wages less $8,750 (the 2026 standard deduction), $930 per personal and dependent exemption and $800 per age 65 or blind exemption, taxed 2% to 5.75%, then divided by the pay periods.",
      "The yearly tax is rounded to the whole dollar before dividing, as in the publication's example.",
      "Without a VA-4: no exemptions. The $8,750 deduction is set to return to $3,000 after 2026, so 2027 needs new numbers.",
    ],
    changes: [],
    examples: [
      { label: "5 exemptions, twice a month, $2,649", official: true, input: st("semimonthly", 2649, { allowances: 5 }), expectedCents: $(109.5) },
      { label: "1 exemption, weekly, $800", official: false, input: st("weekly", 800, { allowances: 1 }), expectedCents: $(30.35) },
    ],
  },

];

/** A set payroll can use: a federal set waits until every amount of its year is confirmed (FederalYear.pending). */
export const taxTableSetReady = (s: TaxTableSet): boolean => s.jurisdiction !== "US" || federalYear(s.year) !== null;
/** Sets shown for approval and used by payroll: every set that is ready. */
export const READY_TAX_TABLE_SETS: readonly TaxTableSet[] = TAX_TABLE_SETS.filter(taxTableSetReady);
export const taxTableSet = (id: string) => READY_TAX_TABLE_SETS.find((s) => s.id === id) ?? null;

/** True when none of the set's examples is printed in the publication, so the checks only catch copying slips: look at it more closely. */
export const needsCloserLook = (s: TaxTableSet) => !s.examples.some((e) => e.official);
export const taxTableName = (s: { jurisdiction: string; year: number }) => `${s.jurisdiction === "US" ? "Federal" : (payrollState(s.jurisdiction)?.name ?? s.jurisdiction)} ${s.year}`;

/** Runs one example through the app's own tax code. */
export function runTaxExample(set: TaxTableSet, e: TaxExample): number | null {
  const i = e.input;
  const numbers = set.carriedFrom ? (taxTableSet(set.carriedFrom)?.year ?? set.year) : set.year;
  if (i.kind === "federal") {
    // Examples check the published tables, so they run even while an amount they don't use is pending.
    const fy = federalYearDraft(numbers);
    return fy ? federalIncomeTax(fy, i.wagesCents, i.frequency, { ...DEFAULT_W4, ...i.w4 }) : null;
  }
  const date = i.payDate ?? `${set.year}-12-18`;
  const r = stateWithholding({
    code: set.jurisdiction,
    payDate: date,
    periodStart: i.periodStart ?? `${set.year}-12-01`,
    frequency: i.frequency,
    wagesCents: i.wagesCents,
    numbersYear: numbers,
    federalW4: { ...DEFAULT_W4, ...i.federal },
    federalTaxCents: i.federalTaxCents,
    stateW4: { ...NO_STATE_W4, ...i.form },
  });
  if (!r || r.problem !== undefined) return null;
  return i.line ? (r.deductions?.find((d) => d.label === i.line)?.cents ?? null) : r.cents;
}

export interface TaxExampleCheck {
  label: string;
  official: boolean;
  expectedCents: number;
  gotCents: number | null;
  matches: boolean;
}

/** Reruns every example in the set. */
export function checkTaxTableSet(set: TaxTableSet): { checks: TaxExampleCheck[]; allMatch: boolean } {
  const checks = set.examples.map((e) => {
    const got = runTaxExample(set, e);
    return { label: e.label, official: e.official, expectedCents: e.expectedCents, gotCents: got, matches: got === e.expectedCents };
  });
  return { checks, allMatch: checks.length > 0 && checks.every((c) => c.matches) };
}

export interface TaxApproval {
  tableId: string;
  revision: number;
  /** Set when the business chose to keep using an earlier year's tables (no set for this year in the app). */
  carriedFrom?: string | null;
}

/** States whose income tax the app works out (so they need tables each year). */
const hasRules = (code: string) => STATES_WITH_INCOME_TAX_RULES.includes(code);

/** The table set ids a pay run on this date needs: federal, and each state with income tax (even before that year's set is in). */
export function requiredTaxTables(payDate: string, workStates: string[]): string[] {
  const year = Number(payDate.slice(0, 4));
  const ids = taxTableSet(`US-${year}`) ? [`US-${year}`] : [];
  for (const s of [...new Set(workStates)].sort()) if (hasRules(s)) ids.push(`${s}-${year}`);
  return ids;
}

/**
 * Which year's numbers a state's withholding uses for a pay date's year: that year,
 * an earlier year the state said carries over (a built-in carried set), or an earlier
 * year the business chose to keep. Null: no tables for that year.
 */
export function numbersYearFor(jurisdiction: string, year: number, approvals: TaxApproval[]): number | null {
  const set = taxTableSet(`${jurisdiction}-${year}`);
  if (set) return set.carriedFrom ? (taxTableSet(set.carriedFrom)?.year ?? null) : year;
  const kept = approvals.find((a) => a.tableId === `${jurisdiction}-${year}` && a.carriedFrom);
  return kept ? numbersYearFor(jurisdiction, year - 1, approvals) : null;
}

/** Sets still needing this business's approval for the run, or null when all are approved. */
export function taxApprovalProblem(payDate: string, workStates: string[], approvals: TaxApproval[]): string | null {
  const year = Number(payDate.slice(0, 4));
  const missing = requiredTaxTables(payDate, workStates).filter((id) => {
    const set = taxTableSet(id);
    if (set) return !approvals.some((a) => a.tableId === id && a.revision === set.revision && !a.carriedFrom);
    return !approvals.some((a) => a.tableId === id && a.carriedFrom);
  });
  if (!missing.length) return null;
  const names = missing.map((id) => {
    const [j] = id.split("-");
    const name = taxTableName({ jurisdiction: j!, year });
    return taxTableSet(id) ? name : `${name} (not in the app yet: update the app, or keep using ${year - 1}'s)`;
  });
  return `Approve the tax tables first: ${names.join(", ")}. Payroll → Tax tables shows what's in them and where they came from.`;
}

export interface CarryForwardOption {
  /** The missing set, like "IL-2027". */
  id: string;
  name: string;
  /** The set to keep using, like "IL-2026". */
  fromId: string;
  fromName: string;
  /** The earlier set must be approved (at its current revision) before it can be kept. */
  fromApproved: boolean;
  /** The business's choice, once made. */
  kept: boolean;
}

/**
 * States with no tables in the app for this year (or, from December 1, next year),
 * where the business may choose to keep using last year's until new ones arrive.
 * Not federal: the IRS changes its tables every year.
 */
export function carryForwardOptions(today: string, workStates: string[], approvals: TaxApproval[]): CarryForwardOption[] {
  const year = Number(today.slice(0, 4));
  const years = today.slice(5) >= "12-01" ? [year, year + 1] : [year];
  const out: CarryForwardOption[] = [];
  for (const s of [...new Set(workStates)].sort().filter(hasRules)) {
    for (const y of years) {
      const id = `${s}-${y}`;
      if (taxTableSet(id)) continue;
      const from = taxTableSet(`${s}-${y - 1}`);
      if (!from) continue;
      out.push({
        id,
        name: taxTableName({ jurisdiction: s, year: y }),
        fromId: from.id,
        fromName: taxTableName(from),
        fromApproved: approvals.some((a) => a.tableId === from.id && a.revision === from.revision && !a.carriedFrom),
        kept: approvals.some((a) => a.tableId === id && a.carriedFrom === from.id),
      });
    }
  }
  return out;
}

/**
 * From November 1, which of next year's sets aren't in the app yet, for the
 * jurisdictions this business pays in (so nobody is surprised in January).
 */
export function nextYearMissing(today: string, workStates: string[]): { year: number; names: string[] } | null {
  const year = Number(today.slice(0, 4));
  if (today.slice(5) < "11-01") return null;
  const next = year + 1;
  const jurisdictions = ["US", ...[...new Set(workStates)].sort().filter(hasRules)];
  // Federal counts as missing until every amount is confirmed (see FederalYear.pending).
  const names = jurisdictions.filter((j) => !taxTableSet(`${j}-${next}`) || (j === "US" && !federalYear(next))).map((j) => taxTableName({ jurisdiction: j, year: next }));
  return names.length ? { year: next, names } : null;
}

