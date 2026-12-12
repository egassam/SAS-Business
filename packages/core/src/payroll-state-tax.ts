/**
 * State income tax withholding, from each state's own publication for the year.
 * Every number here is copied from the source named next to it, and each state's
 * worked examples are tests (packages/core/test/payroll-states.test.ts). A state
 * or date not covered returns a plain problem instead of a guess.
 */
import type { FederalW4, PayFrequency } from "./payroll.js";
import { DEFAULT_W4, PERIODS_PER_YEAR, federalIncomeTax, federalYear } from "./payroll.js";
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
  /** WH-4 line 7 (first-time additional dependents). */
  allowances3: number;
  /** WH-4 line 8 (adopted dependents). */
  allowances4: number;
  /** IA W-4: the total allowance amount, in cents per year. */
  allowanceCents: number;
  /** AZ A-4: the percentage chosen, in basis points (200 = 2.0%). */
  percentBps: number;
  /** Extra withholding asked for, each paycheck. */
  extraCents: number;
  /** Claimed exempt (or AZ's zero percentage). */
  exempt: boolean;
  /** Where a local income tax applies (ids in STATE_FORMS localities; "" for none). */
  locality: string;
  /** Extra local withholding asked for, each paycheck (IT-2104 line 4 or 5). */
  localExtraCents: number;
  /** NJ-W4 line 3: a rate table the employee chose ("A" to "E"), or "" to go by filing status. */
  rateTable: string;
  /** The business's own "only people I pick" rates that apply to this person (ids from payroll-own-rates.ts). */
  ownTaxes: string[];
  /** Where the business entered its own state income tax rate: extra withholding each paycheck, and exempt. */
  ownExtraCents: number;
  ownExempt: boolean;
}
export const NO_STATE_W4: StateW4 = { onFile: false, status: "", allowances: 0, allowances2: 0, allowances3: 0, allowances4: 0, allowanceCents: 0, percentBps: 0, extraCents: 0, exempt: false, locality: "", localExtraCents: 0, rateTable: "", ownTaxes: [], ownExtraCents: 0, ownExempt: false };

/** Something else the state (or a city) takes out of pay besides state income tax. */
export interface StateDeduction {
  label: string;
  cents: number;
}

type Field = "allowances" | "allowances2" | "allowances3" | "allowances4" | "allowanceCents" | "percent" | "rateTable";
export interface StateForm {
  /** The form's name, like "IL-W-4". Null: the state uses the federal W-4. */
  form: string | null;
  statuses: { id: string; label: string }[];
  /** What the status choice is called on this form, when it isn't a filing status. */
  statusLabel?: string;
  fields: { field: Field; label: string; hint?: string }[];
  /** What the app does when no state form is on file. */
  noForm: string;
  /** Whether the form has an extra-amount line and an exempt option. */
  extra: boolean;
  exempt: boolean;
  /** Local income taxes the app handles, asked per person (where they live or work). */
  localities?: { id: string; label: string }[];
  /** What the local choice is called (default "Local income tax"); the app shows a list to pick from when there are many. */
  localityLabel?: string;
  /** A local choice must be made (Indiana counties): "" is not allowed. */
  localityRequired?: boolean;
  /** Label for the form's extra local withholding line, when it has one. */
  localExtra?: string;
  source: string;
}

export const INDIANA_COUNTIES: readonly (readonly [code: string, name: string, rate: number])[] = [
  ["01", "Adams", 0.016],
  ["02", "Allen", 0.0159],
  ["03", "Bartholomew", 0.0175],
  ["04", "Benton", 0.0179],
  ["05", "Blackford", 0.025],
  ["06", "Boone", 0.0171],
  ["07", "Brown", 0.025234],
  ["08", "Carroll", 0.024733],
  ["09", "Cass", 0.0295],
  ["10", "Clark", 0.02],
  ["11", "Clay", 0.0235],
  ["12", "Clinton", 0.0265],
  ["13", "Crawford", 0.0165],
  ["14", "Daviess", 0.015],
  ["15", "Dearborn", 0.014],
  ["16", "Decatur", 0.0245],
  ["17", "DeKalb", 0.0213],
  ["18", "Delaware", 0.015],
  ["19", "Dubois", 0.012],
  ["20", "Elkhart", 0.02],
  ["21", "Fayette", 0.0282],
  ["22", "Floyd", 0.0189],
  ["23", "Fountain", 0.021],
  ["24", "Franklin", 0.017],
  ["25", "Fulton", 0.0288],
  ["26", "Gibson", 0.013],
  ["27", "Grant", 0.0275],
  ["28", "Greene", 0.0235],
  ["29", "Hamilton", 0.011],
  ["30", "Hancock", 0.0194],
  ["31", "Harrison", 0.01],
  ["32", "Hendricks", 0.017],
  ["33", "Henry", 0.0202],
  ["34", "Howard", 0.0235],
  ["35", "Huntington", 0.0195],
  ["36", "Jackson", 0.021],
  ["37", "Jasper", 0.02864],
  ["38", "Jay", 0.025],
  ["39", "Jefferson", 0.0103],
  ["40", "Jennings", 0.025],
  ["41", "Johnson", 0.014],
  ["42", "Knox", 0.017],
  ["43", "Kosciusko", 0.01],
  ["44", "LaGrange", 0.0165],
  ["45", "Lake", 0.015],
  ["46", "LaPorte", 0.0145],
  ["47", "Lawrence", 0.0175],
  ["48", "Madison", 0.0225],
  ["49", "Marion", 0.0202],
  ["50", "Marshall", 0.0125],
  ["51", "Martin", 0.025],
  ["52", "Miami", 0.0254],
  ["53", "Monroe", 0.0214],
  ["54", "Montgomery", 0.0265],
  ["55", "Morgan", 0.0272],
  ["56", "Newton", 0.01],
  ["57", "Noble", 0.0175],
  ["58", "Ohio", 0.02],
  ["59", "Orange", 0.0175],
  ["60", "Owen", 0.025],
  ["61", "Parke", 0.0265],
  ["62", "Perry", 0.014],
  ["63", "Pike", 0.012],
  ["64", "Porter", 0.005],
  ["65", "Posey", 0.0145],
  ["66", "Pulaski", 0.0285],
  ["67", "Putnam", 0.023],
  ["68", "Randolph", 0.03],
  ["69", "Ripley", 0.0238],
  ["70", "Rush", 0.0215],
  ["71", "St. Joseph", 0.0175],
  ["72", "Scott", 0.0216],
  ["73", "Shelby", 0.017],
  ["74", "Spencer", 0.008],
  ["75", "Starke", 0.0171],
  ["76", "Steuben", 0.0199],
  ["77", "Sullivan", 0.017],
  ["78", "Switzerland", 0.0145],
  ["79", "Tippecanoe", 0.0128],
  ["80", "Tipton", 0.026],
  ["81", "Union", 0.0275],
  ["82", "Vanderburgh", 0.0125],
  ["83", "Vermillion", 0.015],
  ["84", "Vigo", 0.02],
  ["85", "Wabash", 0.029],
  ["86", "Warren", 0.0212],
  ["87", "Warrick", 0.01],
  ["88", "Washington", 0.02],
  ["89", "Wayne", 0.0125],
  ["90", "Wells", 0.021],
  ["91", "White", 0.0232],
  ["92", "Whitley", 0.016829],
];

export const AZ_PERCENTS = [50, 100, 150, 200, 250, 300, 350] as const;

export const STATE_FORMS: Record<string, StateForm> = {
  CA: {
    form: "DE 4",
    statuses: [
      { id: "single", label: "Single or married (with two or more incomes)" },
      { id: "married", label: "Married (one income)" },
      { id: "head", label: "Head of household" },
    ],
    fields: [
      { field: "allowances", label: "Regular withholding allowances (Worksheet A)" },
      { field: "allowances2", label: "Allowances for estimated deductions (Worksheet B)" },
    ],
    noForm: "Without a DE 4, California withholds as single with zero allowances. State disability insurance (SDI) is taken out either way.",
    extra: true,
    exempt: true,
    source: "California DE 44 (Rev. 52 (4-26)), Method B exact calculation",
  },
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
  MA: {
    form: "M-4",
    statuses: [
      { id: "other", label: "Not head of household" },
      { id: "head", label: "Head of household" },
    ],
    fields: [
      { field: "allowances", label: "Total exemptions (line 4)", hint: "A claimed spouse counts as 4 here, as the M-4 says." },
      { field: "allowances2", label: "Blind exemptions (you and/or spouse, 0 to 2)" },
    ],
    noForm: "Without an M-4, Massachusetts withholds with zero exemptions. The employee's share of paid family and medical leave (PFML) is taken out either way.",
    extra: true,
    exempt: true,
    source: "Massachusetts Circular M (Rev. 12/25), percentage method, effective January 1, 2026",
  },
  MI: {
    form: "MI-W4",
    statuses: [],
    fields: [{ field: "allowances", label: "Personal and dependent exemptions" }],
    noForm: "Without an MI-W4, Michigan withholds 4.25% with zero exemptions.",
    extra: true,
    exempt: true,
    localities: [
      { id: "", label: "No Michigan city income tax" },
      { id: "city", label: "Lives or works in a Michigan city with income tax (Detroit, Grand Rapids, Lansing, Flint and others)" },
    ],
    source: "Michigan Form 446, 2026 Michigan Income Tax Withholding Guide",
  },
  NJ: {
    form: "NJ-W4",
    statuses: [
      { id: "single", label: "1. Single" },
      { id: "mfj", label: "2. Married/civil union couple joint" },
      { id: "mfs", label: "3. Married/civil union partner separate" },
      { id: "head", label: "4. Head of household" },
      { id: "widow", label: "5. Qualifying widow(er)/surviving civil union partner" },
    ],
    fields: [
      { field: "rateTable", label: "Rate table chosen on line 3", hint: "Leave as \"None\" unless they used the wage chart and wrote a letter on line 3." },
      { field: "allowances", label: "Allowances (line 4)" },
    ],
    noForm: "Without an NJ-W4, New Jersey withholds at Rate A (single) with no allowances. Unemployment, disability and family leave insurance are taken out either way.",
    extra: true,
    exempt: true,
    source: "New Jersey NJ-WT (September 2025) and Withholding Rate Tables (wages paid from October 1, 2020); NJ Department of Labor 2026 worker rates",
  },
  NY: {
    form: "IT-2104",
    statuses: [
      { id: "single", label: "Single or head of household" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at higher single rate" },
    ],
    fields: [
      { field: "allowances", label: "New York State and Yonkers allowances (line 1)" },
      { field: "allowances2", label: "New York City allowances (line 2)", hint: "Only used for New York City residents." },
    ],
    noForm: "Without an IT-2104, New York withholds as single with zero allowances. Disability (DBL) and paid family leave are taken out either way.",
    extra: true,
    exempt: true,
    localities: [
      { id: "", label: "None of these" },
      { id: "nyc", label: "Lives in New York City" },
      { id: "yonkers", label: "Lives in Yonkers" },
      { id: "yonkers_work", label: "Works in Yonkers, lives outside it" },
    ],
    localExtra: "Extra New York City or Yonkers withholding (line 4 or 5)",
    source: "New York NYS-50-T-NYS, NYS-50-T-NYC and NYS-50-T-Y (1/26), Method II exact calculation",
  },
  VA: {
    form: "VA-4",
    statuses: [],
    fields: [
      { field: "allowances", label: "Personal and dependent exemptions" },
      { field: "allowances2", label: "Age 65 and over, and blind exemptions" },
    ],
    noForm: "Without a VA-4, Virginia withholds with no exemptions.",
    extra: true,
    exempt: true,
    source: "Virginia Employer Withholding Instructions (2614086 Rev. 10/26), formula for computing tax",
  },
  ID: {
    form: "ID W-4",
    statuses: [
      { id: "single", label: "A. Single" },
      { id: "married", label: "B. Married" },
      { id: "married_single", label: "C. Married, but withhold at Single rate" },
    ],
    fields: [{ field: "allowances", label: "Idaho allowances (line 1)", hint: "Idaho allowances are worth $0 since the child tax credit ended, so they don't change the amount." }],
    noForm: "Without an ID W-4, the app withholds at the Single rate (Idaho doesn't say; this withholds the most).",
    extra: true,
    exempt: true,
    source: "Idaho EPB00744 (07-23-2026), Table for Percentage Computation Method of Withholding",
  },
  MS: {
    form: "89-350",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married, spouse not employed" },
      { id: "married_both", label: "Married, spouse employed" },
      { id: "head", label: "Head of family" },
    ],
    fields: [{ field: "allowanceCents", label: "Total exemption claimed (line 6, $ per year)", hint: "The dollar total from Form 89-350, like 6,000 or 12,000." }],
    noForm: "Without a Form 89-350, the app withholds as single with no exemption (Mississippi doesn't say; this withholds the most).",
    extra: true,
    exempt: true,
    source: "Mississippi Computer Payroll Accounting, for periods in 2026 (revised 8/13/25)",
  },
  OK: {
    form: "OK-W-4",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at higher Single rate" },
    ],
    fields: [{ field: "allowances", label: "Total allowances (line 5)" }],
    noForm: "Without an OK-W-4, the app withholds as single with zero allowances (Oklahoma doesn't say; this withholds the most).",
    extra: true,
    exempt: true,
    source: "Oklahoma Packet OW-2, Income Tax Withholding Tables, effective January 1, 2026 (revised 11-2025), percentage formula",
  },
  SC: {
    form: "SC W-4",
    statuses: [],
    fields: [{ field: "allowances", label: "Total allowances (line 5)" }],
    noForm: "Without an SC W-4, the app withholds with zero allowances (South Carolina doesn't say; this withholds the most).",
    extra: true,
    exempt: true,
    source: "South Carolina WH-1603F, Formula for Computing South Carolina Withholding Tax (2026: Rev. 11/4/25; 2027: Rev. 10/28/26)",
  },
  KS: {
    form: "K-4",
    statuses: [
      { id: "single", label: "Single" },
      { id: "joint", label: "Joint" },
    ],
    fields: [{ field: "allowances", label: "Total allowances (line 4)" }],
    noForm: "Without a K-4, Kansas requires withholding at the Single rate with no allowances.",
    extra: true,
    exempt: true,
    source: "Kansas KW-100 Withholding Tax Guide (Rev. 10-24) and percentage method tables for wages paid on and after July 1, 2024 (still current)",
  },
  WI: {
    form: "WT-4",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at higher Single rate" },
    ],
    fields: [{ field: "allowances", label: "Total exemptions (line 1d)" }],
    noForm: "Without a WT-4, Wisconsin counts zero exemptions; the app also uses the Single rate.",
    extra: true,
    exempt: true,
    source: "Wisconsin Publication W-166 (1/26), alternate method of withholding",
  },
  ND: {
    form: null,
    statuses: [],
    fields: [],
    noForm: "North Dakota uses the federal W-4: its filing status (2020 and later forms), or marital status and allowances (older forms). Without a W-4, single.",
    extra: false,
    exempt: false,
    source: "North Dakota Income Tax Withholding Rates and Instructions, 2026 calendar year",
  },
  NM: {
    form: "W-4 (state copy)",
    statuses: [
      { id: "single", label: "Single or married filing separately" },
      { id: "married", label: "Married filing jointly" },
      { id: "head", label: "Head of household" },
    ],
    fields: [],
    noForm: "Without a separate New Mexico copy of the W-4, the federal W-4's filing status is used (New Mexico has no state form of its own).",
    extra: true,
    exempt: true,
    source: "New Mexico FYI-104 (Rev. 11/2025), withholding tax tables for wages paid on or after January 1, 2026",
  },
  MN: {
    form: "W-4MN",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at higher Single rate" },
    ],
    fields: [{ field: "allowances", label: "Minnesota withholding allowances" }],
    noForm: "Without a W-4MN, Minnesota requires the Single rate with zero allowances.",
    extra: true,
    exempt: true,
    source: "Minnesota 2026 Minnesota Income Tax Withholding Instruction Booklet and Tax Tables, computer formula",
  },
  VT: {
    form: "W-4VT",
    statuses: [
      { id: "single", label: "Single" },
      { id: "mfj", label: "Married/Civil Union Filing Jointly" },
      { id: "mfs", label: "Married/Civil Union Filing Separately" },
      { id: "married_single", label: "Married, but withhold at higher single rate" },
    ],
    fields: [{ field: "allowances", label: "Vermont allowances" }],
    noForm: "Without a W-4VT, Vermont lets the employer use the federal W-4: married filing jointly uses the married table, everyone else single, older W-4 allowances count, and 30% of any extra federal withholding is added.",
    extra: true,
    exempt: true,
    source: "Vermont GB-1210-2026, 2026 Income Tax Withholding Instructions, Tables, and Charts: percentage method tables",
  },
  CT: {
    form: "CT-W4",
    statusLabel: "Withholding code (line 1)",
    statuses: [
      { id: "A", label: "Code A" },
      { id: "B", label: "Code B" },
      { id: "C", label: "Code C" },
      { id: "D", label: "Code D" },
      { id: "F", label: "Code F" },
    ],
    fields: [],
    noForm: "Without a CT-W4, Connecticut requires a flat 6.99% with no exemption. (Code E on the CT-W4 means no withholding: use \"claimed exempt\".)",
    extra: true,
    exempt: true,
    source: "Connecticut IP 2026(1), Circular CT, and TPG-211, 2026 Withholding Calculation Rules (Rev. 12/25)",
  },
  WV: {
    form: "IT-104",
    statusLabel: "One earner, one job (line 5)",
    statuses: [
      { id: "two", label: "Line 5 not checked (two earners, two or more jobs, or not claimed)" },
      { id: "one", label: "Line 5 checked (one earner, one job: lower withholding)" },
    ],
    fields: [{ field: "allowances", label: "Total exemptions (line 4)" }],
    noForm: "Without an IT-104, the app uses zero exemptions and the two-earner table (West Virginia doesn't say; this withholds the most).",
    extra: true,
    exempt: true,
    source: "West Virginia IT-100.2A, Tables for Percentage Method of Withholding (March 2026, with the 2026 rate cut)",
  },
  MO: {
    form: "MO W-4",
    statuses: [
      { id: "single", label: "Single, married spouse works, or married filing separately" },
      { id: "married", label: "Married (spouse does not work)" },
      { id: "head", label: "Head of household" },
    ],
    fields: [{ field: "allowanceCents", label: "Reduced withholding (line 3, $ per pay period)", hint: "Leave at 0 unless the employee wrote an amount on line 3: then only that amount is withheld." }],
    noForm: "Without a MO W-4, Missouri says to withhold at the single rate.",
    extra: true,
    exempt: true,
    source: "Missouri 2026 Withholding Tax Formula (Form 4282, Employer's Tax Guide, 2026)",
  },
  LA: {
    form: "L-4",
    statusLabel: "Standard deduction (Block A)",
    statuses: [
      { id: "none", label: "0: no standard deduction" },
      { id: "single", label: "1: single or married filing separately" },
      { id: "married", label: "2: married filing jointly, qualifying surviving spouse, or head of household" },
    ],
    fields: [{ field: "allowanceCents", label: "Decrease (line 7, $ per pay period)", hint: "Only if line 7 shows a negative amount. An increase on line 7 goes in the extra amount." }],
    noForm: "Without an L-4, Louisiana says to withhold on all wages with no standard deduction.",
    extra: true,
    exempt: true,
    source: "Louisiana R-1306 (1/26), Withholding Tables and Formulas, effective January 1, 2026",
  },
  NE: {
    form: "W-4N",
    statuses: [
      { id: "single", label: "Single (also head of household, married filing separately)" },
      { id: "married", label: "Married filing jointly or qualifying widow(er)" },
    ],
    fields: [{ field: "allowances", label: "Total allowances (line 1)" }],
    noForm: "Without a W-4N, Nebraska says to withhold as single with no allowances, unless the employee's federal W-4 is from before 2020: then its marital status and allowances are used.",
    extra: true,
    exempt: true,
    source: "Nebraska Circular EN (2026; and 2027 for wages paid from January 1, 2027), percentage method tables",
  },
  MT: {
    form: "MW-4",
    statuses: [
      { id: "single", label: "1a: single or married filing separately" },
      { id: "mfj", label: "1b: married filing jointly or qualifying surviving spouse" },
      { id: "head", label: "1c: head of household" },
      { id: "both", label: "Line 2: married filing jointly, both spouses working" },
    ],
    fields: [{ field: "allowanceCents", label: "Specified withholding (line 4, $ per pay period)", hint: "Leave at 0 unless the employee wrote an amount on line 4: then only that amount is withheld." }],
    noForm: "Without an MW-4, Montana says to withhold as single (line 1a). Montana no longer accepts the federal W-4.",
    extra: true,
    exempt: true,
    source: "Montana Employer and Information Agent Guide with Montana Withholding Tax Tables (V4 November 2025, for 2026), withholding tax formula",
  },
  OR: {
    form: "OR-W-4",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at the higher single rate" },
    ],
    fields: [{ field: "allowances", label: "Total allowances (line 2)" }],
    noForm: "Without an OR-W-4, Oregon uses a federal W-4 from before 2020 (its marital status and allowances); with no such form it withholds 8% of wages. The statewide transit tax (0.1%) and the employee's Paid Leave Oregon share (0.6%) are taken out either way.",
    extra: true,
    exempt: true,
    source: "Oregon Withholding Tax Formulas 150-206-436 (Rev. 12-31-25), effective January 1, 2026",
  },
  HI: {
    form: "HW-4",
    statuses: [
      { id: "single", label: "Single" },
      { id: "married", label: "Married" },
      { id: "married_single", label: "Married, but withhold at higher Single rate" },
      { id: "disabled", label: "Certified disabled person (not subject to withholding)" },
    ],
    fields: [{ field: "allowances", label: "Total allowances (line 4)" }],
    noForm: "Without an HW-4, Hawaii requires withholding as single with no allowances. Hawaii doesn't accept the federal W-4.",
    extra: true,
    exempt: false,
    source: "Hawaii Booklet A, Employer's Tax Guide (Rev. 2025), Appendix Part 1, annualized withholding, for January 1, 2026 and after",
  },
  IN: {
    form: "WH-4",
    statuses: [],
    fields: [
      { field: "allowances", label: "Exemptions (line 5)" },
      { field: "allowances2", label: "Additional dependent exemptions (line 6)" },
      { field: "allowances3", label: "First-time additional dependent exemptions (line 7)" },
      { field: "allowances4", label: "Adopted dependent exemptions (line 8)" },
    ],
    noForm: "Without a WH-4, the app withholds Indiana and county tax with no exemptions (Indiana doesn't say; this withholds the most). The county is still needed.",
    extra: true,
    exempt: false,
    localities: [{ id: "none", label: "Not applicable: didn't live or work in Indiana on January 1" }, ...INDIANA_COUNTIES.map(([code, name]) => ({ id: code, label: `${name} County (${code})` }))],
    localityLabel: "Indiana county on January 1 (where they live; if they lived outside Indiana, where they mainly work)",
    localityRequired: true,
    localExtra: "Extra county withholding (line 10)",
    source: "Indiana Departmental Notice #1, effective October 1, 2026 (R47 / 10-26)",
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
  /** This person's wages this year before this paycheck (for yearly caps). */
  ytdWagesCents?: number;
  /** Use this year's numbers instead of the pay date's year (tables carried forward). */
  numbersYear?: number;
  /** Federal income tax withheld from this paycheck (Oregon subtracts it). Worked out from the federal W-4 when left out. */
  federalTaxCents?: number;
  federalW4: FederalW4;
  stateW4: StateW4;
}

export type StateTaxResult = { cents: number; deductions?: StateDeduction[]; problem?: undefined } | { cents?: undefined; deductions?: undefined; problem: string };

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

// ---- California: DE 44 Method B (exact calculation), plus SDI ------------------------------------
/** Per period, in whole dollars: [low income exemption low, high; standard deduction low, high]. */
const CA_LIE_STD: Record<PayFrequency, readonly [number, number, number, number]> = {
  weekly: [363, 727, 110, 219],
  biweekly: [727, 1454, 219, 439],
  semimonthly: [787, 1575, 238, 476],
  monthly: [1575, 3149, 476, 951],
};
/** Table 2, estimated deduction for 1 to 10 additional allowances, whole dollars. */
const CA_EST: Record<PayFrequency, readonly number[]> = {
  weekly: [19, 38, 58, 77, 96, 115, 135, 154, 173, 192],
  biweekly: [38, 77, 115, 154, 192, 231, 269, 308, 346, 385],
  semimonthly: [42, 83, 125, 167, 208, 250, 292, 333, 375, 417],
  monthly: [83, 167, 250, 333, 417, 500, 583, 667, 750, 833],
};
/** Table 4, exemption allowance credit for 1 to 10 regular allowances, dollars. */
const CA_CREDIT: Record<PayFrequency, readonly number[]> = {
  weekly: [3.24, 6.47, 9.71, 12.95, 16.18, 19.42, 22.66, 25.89, 29.13, 32.37],
  biweekly: [6.47, 12.95, 19.42, 25.89, 32.37, 38.84, 45.31, 51.78, 58.26, 64.73],
  semimonthly: [7.01, 14.03, 21.04, 28.05, 35.06, 42.08, 49.09, 56.1, 63.11, 70.13],
  monthly: [14.03, 28.05, 42.08, 56.1, 70.13, 84.15, 98.18, 112.2, 126.23, 140.25],
};
/** Table 5 rate rows, [over (dollars), rate %, plus (dollars)], by status. */
type Rows = readonly (readonly [number, number, number])[];
const CA_RATES: Record<"single" | "married" | "head", Record<PayFrequency, Rows>> = {
  single: {
    weekly: [[0, 1.1, 0], [213, 2.2, 2.34], [505, 4.4, 8.76], [797, 6.6, 21.61], [1107, 8.8, 42.07], [1399, 10.23, 67.77], [7144, 11.33, 655.48], [8573, 12.43, 817.39], [14288, 13.53, 1527.76], [19231, 14.63, 2196.55]],
    biweekly: [[0, 1.1, 0], [426, 2.2, 4.69], [1010, 4.4, 17.54], [1594, 6.6, 43.24], [2214, 8.8, 84.16], [2798, 10.23, 135.55], [14288, 11.33, 1310.98], [17146, 12.43, 1634.79], [28576, 13.53, 3055.54], [38462, 14.63, 4393.12]],
    semimonthly: [[0, 1.1, 0], [462, 2.2, 5.08], [1094, 4.4, 18.98], [1727, 6.6, 46.83], [2398, 8.8, 91.12], [3030, 10.23, 146.74], [15478, 11.33, 1420.17], [18574, 12.43, 1770.95], [30956, 13.53, 3310.03], [41667, 14.63, 4759.23]],
    monthly: [[0, 1.1, 0], [924, 2.2, 10.16], [2188, 4.4, 37.97], [3454, 6.6, 93.67], [4796, 8.8, 182.24], [6060, 10.23, 293.47], [30956, 11.33, 2840.33], [37148, 12.43, 3541.88], [61912, 13.53, 6620.05], [83334, 14.63, 9518.45]],
  },
  married: {
    weekly: [[0, 1.1, 0], [426, 2.2, 4.69], [1010, 4.4, 17.54], [1594, 6.6, 43.24], [2214, 8.8, 84.16], [2798, 10.23, 135.55], [14288, 11.33, 1310.98], [17146, 12.43, 1634.79], [19231, 13.53, 1893.96], [28575, 14.63, 3158.2]],
    biweekly: [[0, 1.1, 0], [852, 2.2, 9.37], [2020, 4.4, 35.07], [3188, 6.6, 86.46], [4428, 8.8, 168.3], [5596, 10.23, 271.08], [28576, 11.33, 2621.93], [34292, 12.43, 3269.55], [38462, 13.53, 3787.88], [57150, 14.63, 6316.37]],
    semimonthly: [[0, 1.1, 0], [924, 2.2, 10.16], [2188, 4.4, 37.97], [3454, 6.6, 93.67], [4796, 8.8, 182.24], [6060, 10.23, 293.47], [30956, 11.33, 2840.33], [37148, 12.43, 3541.88], [41667, 13.53, 4103.59], [61913, 14.63, 6842.87]],
    monthly: [[0, 1.1, 0], [1848, 2.2, 20.33], [4376, 4.4, 75.95], [6908, 6.6, 187.36], [9592, 8.8, 364.5], [12120, 10.23, 586.96], [61912, 11.33, 5680.68], [74296, 12.43, 7083.79], [83334, 13.53, 8207.21], [123826, 14.63, 13685.78]],
  },
  head: {
    weekly: [[0, 1.1, 0], [426, 2.2, 4.69], [1010, 4.4, 17.54], [1302, 6.6, 30.39], [1612, 8.8, 50.85], [1904, 10.23, 76.55], [9716, 11.33, 875.72], [11659, 12.43, 1095.86], [19231, 13.53, 2037.06], [19431, 14.63, 2064.12]],
    biweekly: [[0, 1.1, 0], [852, 2.2, 9.37], [2020, 4.4, 35.07], [2604, 6.6, 60.77], [3224, 8.8, 101.69], [3808, 10.23, 153.08], [19432, 11.33, 1751.42], [23318, 12.43, 2191.7], [38462, 13.53, 4074.1], [38862, 14.63, 4128.22]],
    semimonthly: [[0, 1.1, 0], [924, 2.2, 10.16], [2189, 4.4, 37.99], [2822, 6.6, 65.84], [3492, 8.8, 110.06], [4125, 10.23, 165.76], [21050, 11.33, 1897.19], [25260, 12.43, 2374.18], [41667, 13.53, 4413.57], [42101, 14.63, 4472.29]],
    monthly: [[0, 1.1, 0], [1848, 2.2, 20.33], [4378, 4.4, 75.99], [5644, 6.6, 131.69], [6984, 8.8, 220.13], [8250, 10.23, 331.54], [42100, 11.33, 3794.4], [50520, 12.43, 4748.39], [83334, 13.53, 8827.17], [84202, 14.63, 8944.61]],
  },
};
/** Table lookup for 1 to 10, else the one-allowance amount times the number claimed. */
const caTable = (t: readonly number[], n: number) => (n <= 0 ? 0 : n <= t.length ? t[n - 1]! : t[0]! * n);
export const CA_SDI_RATE_2026 = 0.013;
function california(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("California", year(i.payDate));
  const sdi = [{ label: "California SDI", cents: round(i.wagesCents * CA_SDI_RATE_2026) }];
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0, deductions: sdi };
  const status = w.status === "married" || w.status === "head" ? w.status : "single";
  // Married with 2 or more allowances, and head of household, use the higher exemption and deduction.
  const high = status === "head" || (status === "married" && w.allowances + w.allowances2 >= 2);
  const [lieLow, lieHigh, stdLow, stdHigh] = CA_LIE_STD[i.frequency];
  if (i.wagesCents <= (high ? lieHigh : lieLow) * 100) return { cents: w.extraCents, deductions: sdi };
  const taxable = Math.max(0, i.wagesCents - caTable(CA_EST[i.frequency], w.allowances2) * 100 - (high ? stdHigh : stdLow) * 100);
  const row = [...CA_RATES[status][i.frequency]].reverse().find(([over]) => taxable > over * 100);
  const tax = row ? $c(row[2]) + round(((taxable - row[0] * 100) * row[1]) / 100) : 0;
  const credit = $c(caTable(CA_CREDIT[i.frequency], w.allowances));
  return { cents: Math.max(0, tax - credit) + w.extraCents, deductions: sdi };
}
const $c = (dollars: number) => Math.round(dollars * 100);

// ---- New York: NYS-50-T Method II (exact calculation) for the state, New York City and Yonkers ----
/**
 * Rounds a cent amount times a 4-decimal rate the way the publications' examples do:
 * to a tenth of a cent first, then to the cent ($165.00 x 0.0753 = $12.4245, printed as $12.43).
 */
const nyRound = (cents: number, rate: number) => Math.round(Math.round((cents * Math.round(rate * 10_000)) / 1_000) / 10);
/** [Table B deduction single, married; Table C one exemption], dollars. */
const NYS_ALLOW: Record<PayFrequency, readonly [number, number, number]> = {
  weekly: [142.3, 152.9, 19.25],
  biweekly: [284.6, 305.8, 38.5],
  semimonthly: [308.35, 331.25, 41.65],
  monthly: [616.7, 662.5, 83.3],
};
const NYC_ALLOW: Record<PayFrequency, readonly [number, number, number]> = {
  weekly: [96.15, 105.75, 19.25],
  biweekly: [192.3, 211.5, 38.5],
  semimonthly: [208.35, 229.15, 41.65],
  monthly: [416.7, 458.3, 83.3],
};
type NyTable = { overs: readonly number[]; adds: readonly number[]; methodIII: number };
const NYS_SINGLE_RATES = [0.039, 0.044, 0.0515, 0.054, 0.059, 0.0703, 0.0753, 0.064, 0.1144, 0.0735];
const NYS_MARRIED_RATES = [0.039, 0.044, 0.0515, 0.054, 0.059, 0.0657, 0.0707, 0.0801, 0.064, 0.1349, 0.0735, 0.0765];
const NYS: Record<"single" | "married", Record<PayFrequency, NyTable>> = {
  single: {
    weekly: { overs: [0, 163, 225, 267, 1551, 1862, 2070, 3032, 4142, 5104], adds: [0, 6.38, 9.08, 11.27, 80.58, 98.9, 113.58, 186.02, 257.1, 367.13], methodIII: 20722 },
    biweekly: { overs: [0, 327, 450, 535, 3102, 3723, 4140, 6063, 8285, 10208], adds: [0, 12.77, 18.15, 22.54, 161.15, 197.81, 227.15, 372.04, 514.19, 734.27], methodIII: 41444 },
    semimonthly: { overs: [0, 354, 488, 579, 3360, 4033, 4485, 6569, 8975, 11058], adds: [0, 13.83, 19.67, 24.42, 174.58, 214.29, 246.08, 403.04, 557.04, 795.46], methodIII: 44898 },
    monthly: { overs: [0, 708, 975, 1158, 6721, 8067, 8971, 13138, 17950, 22117], adds: [0, 27.67, 39.33, 48.83, 349.17, 428.58, 492.17, 806.08, 1114.08, 1590.92], methodIII: 89796 },
  },
  married: {
    weekly: { overs: [0, 163, 225, 267, 1551, 1862, 2070, 3032, 4068, 6215, 7177, 20722], adds: [0, 6.38, 9.08, 11.27, 80.58, 98.9, 112.6, 180.54, 263.62, 401.04, 530.77, 1526.33], methodIII: 41449 },
    biweekly: { overs: [0, 327, 450, 535, 3102, 3723, 4140, 6063, 8137, 12431, 14354, 41444], adds: [0, 12.77, 18.15, 22.54, 161.15, 197.81, 225.19, 361.08, 527.23, 802.08, 1061.54, 3052.65], methodIII: 82898 },
    semimonthly: { overs: [0, 354, 488, 579, 3360, 4033, 4485, 6569, 8815, 13467, 15550, 44898], adds: [0, 13.83, 19.67, 24.42, 174.58, 214.29, 243.96, 391.17, 571.17, 868.92, 1150, 3307.04], methodIII: 89806 },
    monthly: { overs: [0, 708, 975, 1158, 6721, 8067, 8971, 13138, 17629, 26933, 31100, 89796], adds: [0, 27.67, 39.33, 48.83, 349.17, 428.58, 487.92, 782.33, 1142.33, 1737.83, 2300, 6614.08], methodIII: 179613 },
  },
};
const NYC_RATES = [0.0205, 0.028, 0.0325, 0.0395, 0.0415, 0.0425];
/** New York City: the same table for single and married. */
const NYC: Record<PayFrequency, NyTable> = {
  weekly: { overs: [0, 154, 167, 288, 481, 1154], adds: [0, 3.15, 3.54, 7.46, 15.06, 43], methodIII: Infinity },
  biweekly: { overs: [0, 308, 334, 577, 962, 2308], adds: [0, 6.31, 7.08, 14.92, 30.12, 86], methodIII: Infinity },
  semimonthly: { overs: [0, 333, 362, 625, 1042, 2500], adds: [0, 6.83, 7.67, 16.17, 32.63, 93.17], methodIII: Infinity },
  monthly: { overs: [0, 667, 725, 1250, 2083, 5000], adds: [0, 13.67, 15.33, 32.33, 65.25, 186.33], methodIII: Infinity },
};
/** Method II: net wages after Table A, then the line's rate on the part over column 3, plus column 5. Null at Method III pay. */
function nyMethodII(wagesCents: number, allow: readonly [number, number, number], married: boolean, exemptions: number, t: NyTable, rates: readonly number[]): number | null {
  const net = Math.max(0, wagesCents - $c(married ? allow[1] : allow[0]) - exemptions * $c(allow[2]));
  if (net >= t.methodIII * 100) return null;
  let k = 0;
  while (k + 1 < t.overs.length && net >= t.overs[k + 1]! * 100) k++;
  return nyRound(net - t.overs[k]! * 100, rates[k]!) + $c(t.adds[k]!);
}
export const NY_SDI_RATE = 0.005;
/** The employee's disability (DBL) share is capped at 60 cents a week. */
const NY_SDI_CAP: Record<PayFrequency, number> = { weekly: 60, biweekly: 120, semimonthly: 130, monthly: 260 };
export const NY_PFL_2026 = { rate: 0.00432, capCents: 411_91 };
function newYork(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("New York", year(i.payDate));
  const ytd = i.ytdWagesCents ?? 0;
  const pflSoFar = Math.min(NY_PFL_2026.capCents, round(ytd * NY_PFL_2026.rate));
  const deductions: StateDeduction[] = [
    { label: "New York disability (DBL)", cents: Math.min(round(i.wagesCents * NY_SDI_RATE), NY_SDI_CAP[i.frequency]) },
    { label: "New York paid family leave", cents: Math.max(0, Math.min(round(i.wagesCents * NY_PFL_2026.rate), NY_PFL_2026.capCents - pflSoFar)) },
  ];
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  const local = i.stateW4.locality;
  // Yonkers nonresident earnings tax (Method VIII): 0.5% of yearly pay after an exclusion, per period.
  if (local === "yonkers_work") {
    const p = PERIODS_PER_YEAR[i.frequency];
    const annual = i.wagesCents * p;
    const exclusion = annual <= 1_000_000 ? 300_000 : annual <= 2_000_000 ? 200_000 : annual <= 3_000_000 ? 100_000 : 0;
    const cents = annual < 400_000 ? 0 : round(((annual - exclusion) * 0.005) / p);
    deductions.unshift({ label: "Yonkers nonresident earnings tax", cents });
  }
  if (w.exempt) return { cents: 0, deductions };
  const married = w.status === "married";
  const state = nyMethodII(i.wagesCents, NYS_ALLOW[i.frequency], married, w.allowances, NYS[married ? "married" : "single"][i.frequency], married ? NYS_MARRIED_RATES : NYS_SINGLE_RATES);
  if (state === null) return { problem: "This paycheck is high enough that New York requires its top-rate method (Method III), which isn't in the app yet." };
  if (local === "nyc") {
    const nyc = nyMethodII(i.wagesCents, NYC_ALLOW[i.frequency], married, w.allowances2, NYC[i.frequency], NYC_RATES)!;
    deductions.unshift({ label: "New York City income tax", cents: nyc + w.localExtraCents });
  }
  // Yonkers resident: 16.75% of the New York State amount.
  if (local === "yonkers") deductions.unshift({ label: "Yonkers income tax", cents: nyRound(state, 0.1675) + w.localExtraCents });
  return { cents: state + w.extraCents, deductions };
}

// ---- New Jersey: percentage method rate tables A to E (wages paid from October 1, 2020), plus UI/WF/SWF, DI and FLI ----
/** Rows of [over (dollars), base (dollars), rate %] per period; allowance value per period. */
type NjRows = readonly (readonly [number, number, number])[];
const NJ_ALLOWANCE: Record<PayFrequency, number> = { weekly: 19.2, biweekly: 38.4, semimonthly: 41.6, monthly: 83.3 };
const NJ: Record<"A" | "B" | "C" | "D" | "E", Record<PayFrequency, NjRows>> = {
  A: {
    weekly: [[0, 0, 1.5], [385, 5.77, 2], [673, 11.54, 3.9], [769, 15.29, 6.1], [1442, 56.35, 7], [9615, 628.46, 9.9], [19231, 1580.38, 11.8]],
    biweekly: [[0, 0, 1.5], [769, 12, 2], [1346, 23, 3.9], [1538, 31, 6.1], [2885, 113, 7], [19231, 1257, 9.9], [38462, 3161, 11.8]],
    semimonthly: [[0, 0, 1.5], [833, 13, 2], [1458, 25, 3.9], [1667, 33, 6.1], [3125, 122, 7], [20833, 1362, 9.9], [41667, 3424, 11.8]],
    monthly: [[0, 0, 1.5], [1667, 25, 2], [2917, 50, 3.9], [3333, 66, 6.1], [6250, 244, 7], [41667, 2723, 9.9], [83333, 6848, 11.8]],
  },
  B: {
    weekly: [[0, 0, 1.5], [385, 5.77, 2], [962, 17.31, 2.7], [1346, 27.69, 3.9], [1538, 35.19, 6.1], [2885, 117.31, 7], [9615, 588.46, 9.9], [19231, 1540.38, 11.8]],
    biweekly: [[0, 0, 1.5], [769, 12, 2], [1923, 35, 2.7], [2692, 55, 3.9], [3077, 70, 6.1], [5769, 235, 7], [19231, 1177, 9.9], [38462, 3081, 11.8]],
    semimonthly: [[0, 0, 1.5], [833, 12.5, 2], [2083, 37.5, 2.7], [2917, 59.99, 3.9], [3333, 76.25, 6.1], [6250, 254.19, 7], [20833, 1275, 9.9], [41667, 3338, 11.8]],
    monthly: [[0, 0, 1.5], [1667, 25, 2], [4167, 75, 2.7], [5833, 120, 3.9], [6667, 153, 6.1], [12500, 508, 7], [41667, 2550, 9.9], [83333, 6675, 11.8]],
  },
  C: {
    weekly: [[0, 0, 1.5], [385, 5.77, 2.3], [769, 14.62, 2.8], [962, 20, 3.5], [1154, 26.73, 5.6], [2885, 123.65, 6.6], [9615, 567.88, 9.9], [19231, 1519.81, 11.8]],
    biweekly: [[0, 0, 1.5], [769, 11.54, 2.3], [1538, 29.23, 2.8], [1923, 40, 3.5], [2308, 53.46, 5.6], [5769, 247.31, 6.6], [19231, 1135.77, 9.9], [38462, 3039.62, 11.8]],
    semimonthly: [[0, 0, 1.5], [833, 12.5, 2.3], [1667, 31.67, 2.8], [2083, 43.33, 3.5], [2500, 57.92, 5.6], [6250, 267.92, 6.6], [20833, 1230.42, 9.9], [41667, 3292.92, 11.8]],
    monthly: [[0, 0, 1.5], [1667, 25, 2.3], [3333, 63.33, 2.8], [4167, 86.67, 3.5], [5000, 115.83, 5.6], [12500, 535.85, 6.6], [41667, 2460.83, 9.9], [83333, 6585.83, 11.8]],
  },
  D: {
    weekly: [[0, 0, 1.5], [385, 5.77, 2.7], [769, 16.15, 3.4], [962, 22.69, 4.3], [1154, 30.96, 5.6], [2885, 127.88, 6.5], [9615, 565.38, 9.9], [19231, 1517.31, 11.8]],
    biweekly: [[0, 0, 1.5], [769, 11.54, 2.7], [1538, 32.31, 3.4], [1923, 45.38, 4.3], [2308, 61.92, 5.6], [5769, 255.77, 6.5], [19231, 1130.77, 9.9], [38462, 3034.62, 11.8]],
    semimonthly: [[0, 0, 1.5], [833, 12.5, 2.7], [1667, 35, 3.4], [2083, 49.17, 4.3], [2500, 67.08, 5.6], [6250, 277.08, 6.5], [20833, 1225, 9.9], [41667, 3287.5, 11.8]],
    monthly: [[0, 0, 1.5], [1667, 25, 2.7], [3333, 70, 3.4], [4167, 98.33, 4.3], [5000, 134.17, 5.6], [12500, 554.17, 6.5], [41667, 2450, 9.9], [83333, 6575, 11.8]],
  },
  E: {
    weekly: [[0, 0, 1.5], [385, 5.77, 2], [673, 11.54, 5.8], [1923, 84.04, 6.5], [9615, 584.04, 9.9], [19231, 1535.96, 11.8]],
    biweekly: [[0, 0, 1.5], [769, 12, 2], [1346, 23, 5.8], [3846, 168, 6.5], [19231, 1168, 9.9], [38462, 3072, 11.8]],
    semimonthly: [[0, 0, 1.5], [833, 13, 2], [1458, 25, 5.8], [4167, 182, 6.5], [20833, 1265, 9.9], [41667, 3328, 11.8]],
    monthly: [[0, 0, 1.5], [1667, 25, 2], [2917, 50, 5.8], [8333, 364, 6.5], [41667, 2531, 9.9], [83333, 6656, 11.8]],
  },
};
/** Worker contributions for 2026 (NJ Department of Labor rate information). */
export const NJ_WORKER_2026 = { uiWfSwf: 0.00425, uiBaseCents: 44_800_00, di: 0.0019, fli: 0.0023, diFliBaseCents: 171_100_00 };
/** The part of this paycheck under a yearly wage base. */
const underBase = (i: StateTaxInput, baseCents: number) => Math.max(0, Math.min(i.wagesCents, baseCents - (i.ytdWagesCents ?? 0)));
function newJersey(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("New Jersey", year(i.payDate));
  const k = NJ_WORKER_2026;
  const deductions: StateDeduction[] = [
    { label: "New Jersey UI/WF/SWF", cents: round(underBase(i, k.uiBaseCents) * k.uiWfSwf) },
    { label: "New Jersey disability (DI)", cents: round(underBase(i, k.diFliBaseCents) * k.di) },
    { label: "New Jersey family leave (FLI)", cents: round(underBase(i, k.diFliBaseCents) * k.fli) },
  ];
  // Without an NJ-W4: Rate A (single) with no allowances.
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0, deductions };
  const table = (["A", "B", "C", "D", "E"] as const).find((t) => t === w.rateTable) ?? (["mfj", "head", "widow"].includes(w.status) ? "B" : "A");
  const taxable = Math.max(0, i.wagesCents - w.allowances * $c(NJ_ALLOWANCE[i.frequency]));
  const row = [...NJ[table][i.frequency]].reverse().find(([over]) => taxable > over * 100);
  const cents = row ? $c(row[1]) + round(((taxable - row[0] * 100) * row[2]) / 100) : 0;
  return { cents: cents + w.extraCents, deductions };
}

// ---- Virginia: annualized formula (Employer Withholding Instructions, Rev. 10/26) -----------------
function virginia(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Virginia", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  // T = G×P − [$8,750 + E1×$930 + E2×$800], in dollars.
  const t = Math.max(0, (i.wagesCents * p) / 100 - (8750 + w.allowances * 930 + w.allowances2 * 800));
  const annual = t <= 3000 ? 0.02 * t : t <= 5000 ? 60 + 0.03 * (t - 3000) : t <= 17000 ? 120 + 0.05 * (t - 5000) : 720 + 0.0575 * (t - 17000);
  // The publication's example rounds the yearly tax to the whole dollar, then divides by the pay periods.
  return { cents: round((Math.round(annual) * 100) / p) + w.extraCents };
}

// ---- Michigan: 4.25% after $5,900 per exemption (Form 446, 2026) ----------------------------------
function michigan(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Michigan", year(i.payDate));
  if (i.stateW4.locality === "city") {
    return { problem: "Michigan city income tax (Detroit, Grand Rapids, Lansing, Flint and other cities) isn't in the app yet, so payroll can't run for someone who lives or works in one of those cities." };
  }
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0 };
  const exemptions = round((w.allowances * 5_900_00) / PERIODS_PER_YEAR[i.frequency]);
  return { cents: round(Math.max(0, i.wagesCents - exemptions) * 0.0425) + w.extraCents };
}

// ---- Massachusetts: Circular M (Rev. 12/25) percentage method, 5% (9% over $1,107,750), plus PFML ----
/** [one exemption, each exemption when more than one, plus, head of household value, blind value, no-withholding floor], dollars per period. */
const MA: Record<PayFrequency, readonly [number, number, number, number, number, number]> = {
  weekly: [85, 19, 66, 2.31, 2.12, 154],
  biweekly: [169, 38, 131, 4.62, 4.23, 308],
  semimonthly: [183, 42, 141, 5, 4.58, 333],
  monthly: [367, 83, 284, 10, 9.17, 667],
};
export const MA_SURTAX_FROM_2026 = 1_107_750;
/** The employee's most PFML share for 2026 (0.18% family plus 0.28% medical), on wages up to the Social Security wage base. */
export const MA_PFML_2026 = { rate: 0.0046, baseCents: 184_500_00 };
function massachusetts(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Massachusetts", year(i.payDate));
  const deductions: StateDeduction[] = [{ label: "Massachusetts paid family and medical leave", cents: round(underBase(i, MA_PFML_2026.baseCents) * MA_PFML_2026.rate) }];
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0, deductions };
  const [one, each, plus, head, blind, floor] = MA[i.frequency];
  const n = w.allowances;
  if (n >= 1 && i.wagesCents < floor * 100) return { cents: w.extraCents, deductions };
  // Step 1: Social Security and Medicare taken out of this check, up to $2,000 for the year.
  const ficaSoFar = Math.min(2_000_00, round((i.ytdWagesCents ?? 0) * 0.0765));
  const fica = Math.min(round(i.wagesCents * 0.062) + round(i.wagesCents * 0.0145), 2_000_00 - ficaSoFar);
  // Step 2: exemption factors.
  const factor = n === 0 ? 0 : n === 1 ? one : each * n + plus;
  const p = PERIODS_PER_YEAR[i.frequency];
  const annual = Math.max(0, i.wagesCents - fica - factor * 100) * p;
  const surtaxFrom = MA_SURTAX_FROM_2026 * 100;
  const annualTax = Math.min(annual, surtaxFrom) * 0.05 + Math.max(0, annual - surtaxFrom) * 0.09;
  let cents = round(annualTax / p);
  if (w.status === "head") cents -= $c(head);
  cents -= w.allowances2 * $c(blind);
  return { cents: Math.max(0, cents) + w.extraCents, deductions };
}

// ---- Idaho: 5.3% over a threshold by status (EPB00744, 07-23-2026) -------------------------------
/** [single (and head of household), married] amount withheld nothing on, per period, in dollars. */
const IDAHO: Record<PayFrequency, readonly [number, number]> = {
  weekly: [310, 619],
  biweekly: [619, 1238],
  semimonthly: [671, 1342],
  monthly: [1342, 2683],
};
export const IDAHO_TABLE_FROM = "2026-07-23";
function idaho(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Idaho", year(i.payDate));
  if (i.payDate < IDAHO_TABLE_FROM) {
    return { problem: "Idaho's current tables are dated July 23, 2026, and Idaho no longer publishes the earlier ones. Run payroll in Idaho for pay dates from July 23, 2026." };
  }
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  // Each allowance is worth $0 (the Idaho child tax credit has ended), so allowances change nothing.
  const [single, married] = IDAHO[i.frequency];
  const over = Math.max(0, i.wagesCents - (w.status === "married" ? married : single) * 100);
  // Rounded to the whole dollar, as Idaho says.
  return { cents: round((over * 0.053) / 100) * 100 + w.extraCents };
}

// ---- Mississippi: annualized, 4% over $10,000, whole dollars (Computer Payroll Accounting 2026) --------
function mississippi(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Mississippi", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const stded = w.status === "married" ? 4_600_00 : w.status === "head" ? 3_400_00 : 2_300_00;
  const ti = i.wagesCents * p - (w.allowanceCents + stded);
  const tax = ti > 10_000_00 ? (ti - 10_000_00) * 0.04 : 0;
  // Pay period tax and the extra amount are both whole dollars.
  return { cents: round(tax / p / 100) * 100 + w.extraCents };
}

// ---- Oklahoma: percentage formula, 2.5% to 4.5% (Packet OW-2, 2026) ------------------------------
/** Per period, dollars: allowance, then for single and for married the bracket starts [none, 2.5%, 3.5%, 4.5%] and the amounts at the 3.5% and 4.5% starts. */
const OKLAHOMA: Record<PayFrequency, { allowance: number; single: readonly number[]; married: readonly number[] }> = {
  weekly: { allowance: 19.23, single: [194, 216, 261, 0.55, 2.1], married: [388, 433, 521, 1.11, 4.2] },
  biweekly: { allowance: 38.46, single: [388, 433, 521, 1.11, 4.2], married: [777, 865, 1042, 2.21, 8.4] },
  semimonthly: { allowance: 41.67, single: [421, 469, 565, 1.2, 4.55], married: [842, 938, 1129, 2.4, 9.1] },
  monthly: { allowance: 83.33, single: [842, 938, 1129, 2.4, 9.1], married: [1683, 1875, 2258, 4.79, 18.21] },
};
function oklahoma(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Oklahoma", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const t = OKLAHOMA[i.frequency];
  const [b1, b2, b3, a2, a3] = w.status === "married" ? t.married : t.single;
  const net = (i.wagesCents - w.allowances * $c(t.allowance)) / 100;
  const tax = net <= b1! ? 0 : net <= b2! ? 0.025 * (net - b1!) : net <= b3! ? a2! + 0.035 * (net - b2!) : a3! + 0.045 * (net - b3!);
  // Rounded to the whole dollar, as Oklahoma requires.
  return { cents: Math.round(tax + 1e-9) * 100 + w.extraCents };
}

// ---- South Carolina: annualized formula (WH-1603F) ----------------------------------------------
/** Per year: amount per allowance, deduction cap (10% of wages when 1 or more allowances), and the brackets [from, rate, subtract]. */
const SOUTH_CAROLINA: Record<number, { allowance: number; cap: number; brackets: readonly (readonly [number, number, number])[] }> = {
  2026: { allowance: 5000, cap: 7500, brackets: [[0, 0, 0], [3640, 0.03, 109.2], [18230, 0.06, 656.1]] },
  2027: { allowance: 2250, cap: 3750, brackets: [[0, 0.0199, 0], [19000, 0.0521, 611.8]] },
};
function southCarolina(i: StateTaxInput): StateTaxResult {
  const t = SOUTH_CAROLINA[numbersYear(i)];
  if (!t) return notYet("South Carolina", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : NO_STATE_W4;
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const annual = (i.wagesCents * p) / 100;
  const n = w.allowances;
  const taxable = Math.max(0, annual - (n > 0 ? n * t.allowance + Math.min(annual * 0.1, t.cap) : 0));
  const [, rate, minus] = [...t.brackets].reverse().find(([from]) => taxable >= from)!;
  // The yearly tax in cents, then divided by the pay periods and rounded to the cent, as in WH-1603F's example.
  const taxCents = Math.max(0, round(taxable * rate * 100) - round(minus * 100));
  return { cents: round(taxCents / p) + w.extraCents };
}

// ---- Kansas: percentage formula, 5.2% and 5.58% (KW-100 Rev. 10-24; tables from July 1, 2024) ------
/** Per period, dollars: one $9,160 allowance, two (Joint), each further $2,320 allowance; then [start of 5.2%, start of 5.58%, tax at that start] single, married. */
const KANSAS: Record<PayFrequency, { one: number; two: number; more: number; single: readonly [number, number, number]; married: readonly [number, number, number] }> = {
  weekly: { one: 176.15, two: 352.31, more: 44.62, single: [69, 512, 23], married: [158, 1043, 46] },
  biweekly: { one: 352.31, two: 704.62, more: 89.23, single: [139, 1023, 46], married: [317, 2086, 92] },
  semimonthly: { one: 381.67, two: 763.33, more: 96.67, single: [150, 1109, 49.83], married: [343, 2260, 99.67] },
  monthly: { one: 763.33, two: 1526.67, more: 193.33, single: [300, 2217, 99.67], married: [687, 4520, 199.33] },
};
function kansas(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Kansas", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const t = KANSAS[i.frequency];
  const joint = w.status === "joint";
  // The first allowance (the first two at the Joint rate) is the $9,160 personal exemption; each one after is $2,320.
  // This is how Kansas's own wage bracket tables count them (checked against the weekly tables).
  const n = w.allowances;
  const allowance = n === 0 ? 0 : joint && n >= 2 ? t.two + (n - 2) * t.more : t.one + (n - 1) * t.more;
  const [from1, from2, base2] = joint ? t.married : t.single;
  const net = (i.wagesCents - $c(allowance)) / 100;
  const tax = net <= from1 ? 0 : net <= from2 ? 0.052 * (net - from1) : base2 + 0.0558 * (net - from2);
  // Rounded to the whole dollar, as KW-100 allows and its wage bracket tables do.
  return { cents: Math.round(tax + 1e-9) * 100 + w.extraCents };
}

// ---- Wisconsin: alternate method (Publication W-166 (1/26)) -----------------------------------------
function wisconsin(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Wisconsin", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const gross = (i.wagesCents * p) / 100;
  const married = w.status === "married";
  const deduction = married
    ? gross < 25_727 ? 9_461 : gross >= 73_032 ? 0 : 9_461 - 0.2 * (gross - 25_727)
    : gross < 17_780 ? 6_702 : gross >= 73_630 ? 0 : 6_702 - 0.12 * (gross - 17_780);
  const net = Math.max(0, gross - deduction - w.allowances * 400);
  const tax = net <= 12_760 ? 0.0354 * net : net <= 25_520 ? 451.7 + 0.0465 * (net - 12_760) : net <= 280_950 ? 1_045.04 + 0.053 * (net - 25_520) : 14_582.83 + 0.0765 * (net - 280_950);
  // The yearly tax to the cent, then divided by the pay periods, as in W-166's examples.
  return { cents: round(round(tax * 100) / p) + w.extraCents };
}

// ---- North Dakota: from the federal W-4 (Withholding Rates and Instructions, 2026) --------------------
/** 2020 and later W-4s: yearly, [over, base, rate] rows by federal filing status. */
const ND_2020: Record<"married" | "head" | "single", readonly (readonly [number, number, number])[]> = {
  married: [[0, 0, 0], [57_500, 0, 0.0195], [168_525, 2_164.99, 0.025]],
  head: [[0, 0, 0], [78_475, 0, 0.0195], [289_675, 4_118.4, 0.025]],
  single: [[0, 0, 0], [57_625, 0, 0.0195], [258_450, 3_916.09, 0.025]],
};
/** Older W-4s: allowance, then [over, base at 2.5%, 2.5% from] single and married, dollars per period. */
const ND_2019: Record<PayFrequency, { allowance: number; single: readonly [number, number, number]; married: readonly [number, number, number] }> = {
  weekly: { allowance: 97, single: [1_108, 75.31, 4_970], married: [1_106, 41.63, 3_241] },
  biweekly: { allowance: 194, single: [2_216, 150.62, 9_940], married: [2_212, 83.27, 6_482] },
  semimonthly: { allowance: 210, single: [2_401, 163.18, 10_769], married: [2_396, 90.21, 7_022] },
  monthly: { allowance: 420, single: [4_802, 326.35, 21_538], married: [4_792, 180.41, 14_044] },
};
function northDakota(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("North Dakota", year(i.payDate));
  const f = i.federalW4;
  const wages = i.wagesCents / 100;
  let tax: number;
  if (f.form === "2019") {
    const t = ND_2019[i.frequency];
    const [over, base2, from2] = f.filingStatus === "married" ? t.married : t.single;
    const net = wages - f.allowances * t.allowance;
    tax = net <= over ? 0 : net <= from2 ? 0.0195 * (net - over) : base2 + 0.025 * (net - from2);
  } else {
    const p = PERIODS_PER_YEAR[i.frequency];
    const annual = wages * p;
    const [over, base, rate] = [...ND_2020[f.filingStatus]].reverse().find(([o]) => annual >= o)!;
    tax = (base + rate * (annual - over)) / p;
  }
  // Rounded to the nearest whole dollar.
  return { cents: Math.round(tax + 1e-9) * 100 };
}

// ---- New Mexico: percentage method tables per pay period (FYI-104 Rev. 11/2025) --------------------
type NmRow = readonly [over: number, base: number, rate: number];
const nmRows = (overs: readonly number[], bases: readonly number[]): NmRow[] => {
  const rates = [0.015, 0.032, 0.032, 0.043, 0.043, 0.047, 0.047, 0.049, 0.059];
  return overs.map((o, k) => [o, bases[k]!, rates[k]!] as const);
};
/** FYI-104 Tables 1 to 4, dollars: the bracket starts and the tax at each start, for single, married and head of household. */
const NEW_MEXICO: Record<PayFrequency, Record<"single" | "married" | "head", NmRow[]>> = {
  weekly: {
    single: nmRows([155, 261, 395, 472, 645, 799, 1126, 1434, 4193], [0, 1.59, 5.89, 8.36, 15.8, 22.41, 37.78, 52.24, 187.46]),
    married: nmRows([310, 463, 617, 790, 1098, 1271, 1963, 2233, 6367], [0, 2.31, 7.23, 12.77, 26, 33.44, 65.98, 78.63, 281.23]),
    head: nmRows([232, 386, 540, 713, 1021, 1194, 1886, 2155, 6290], [0, 2.31, 7.23, 12.77, 26, 33.44, 65.98, 78.63, 281.23]),
  },
  biweekly: {
    single: nmRows([310, 521, 790, 944, 1290, 1598, 2252, 2867, 8387], [0, 3.17, 11.79, 16.71, 31.6, 44.83, 75.56, 104.48, 374.92]),
    married: nmRows([619, 927, 1235, 1581, 2196, 2542, 3927, 4465, 12735], [0, 4.62, 14.46, 25.54, 52, 66.88, 131.96, 157.27, 562.46]),
    head: nmRows([464, 772, 1080, 1426, 2041, 2388, 3772, 4311, 12580], [0, 4.62, 14.46, 25.54, 52, 66.88, 131.96, 157.27, 562.46]),
  },
  semimonthly: {
    single: nmRows([335, 565, 856, 1023, 1398, 1731, 2440, 3106, 9085], [0, 3.44, 12.77, 18.1, 34.23, 48.56, 81.85, 113.19, 406.17]),
    married: nmRows([671, 1004, 1338, 1713, 2379, 2754, 4254, 4838, 13796], [0, 5, 15.67, 27.67, 56.33, 72.46, 142.96, 170.38, 609.33]),
    head: nmRows([503, 836, 1170, 1545, 2211, 2586, 4086, 4670, 13628], [0, 5, 15.67, 27.67, 56.33, 72.46, 142.96, 170.38, 609.33]),
  },
  monthly: {
    single: nmRows([671, 1129, 1713, 2046, 2796, 3463, 4879, 6213, 18171], [0, 6.88, 25.54, 36.21, 68.46, 97.13, 163.71, 226.38, 812.33]),
    married: nmRows([1342, 2008, 2675, 3425, 4758, 5508, 8508, 9675, 27592], [0, 10, 31.33, 55.33, 112.67, 144.92, 285.92, 340.75, 1218.67]),
    head: nmRows([1006, 1673, 2340, 3090, 4423, 5173, 8173, 9340, 27256], [0, 10, 31.33, 55.33, 112.67, 144.92, 285.92, 340.75, 1218.67]),
  },
};
function newMexico(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("New Mexico", year(i.payDate));
  const w = i.stateW4;
  if (w.onFile && w.exempt) return { cents: 0 };
  const status = (w.onFile ? w.status : i.federalW4.filingStatus) as "single" | "married" | "head";
  const rows = NEW_MEXICO[i.frequency][status] ?? NEW_MEXICO[i.frequency].single;
  const wages = i.wagesCents / 100;
  const row = [...rows].reverse().find(([over]) => wages > over);
  const tax = row ? row[1] + row[2] * (wages - row[0]) : 0;
  return { cents: round(tax * 100) + (w.onFile ? w.extraCents : 0) };
}

// ---- Minnesota: computer formula (2026 withholding instruction booklet) ----------------------------
/** Yearly [over, base, rate] after $5,300 per allowance. */
const MINNESOTA: Record<"single" | "married", readonly (readonly [number, number, number])[]> = {
  single: [[0, 0, 0], [4_700, 0, 0.0535], [38_010, 1_782.09, 0.068], [114_130, 6_958.25, 0.0785], [207_850, 14_315.27, 0.0985]],
  married: [[0, 0, 0], [14_700, 0, 0.0535], [63_400, 2_605.45, 0.068], [208_180, 12_450.49, 0.0785], [352_630, 23_789.82, 0.0985]],
};
function minnesota(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Minnesota", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const net = (i.wagesCents * p) / 100 - w.allowances * 5_300;
  if (net <= 0) return { cents: w.extraCents };
  const [over, base, rate] = [...MINNESOTA[w.status === "married" ? "married" : "single"]].reverse().find(([o]) => net > o)!;
  // "You may round the amount to the nearest dollar": the app does, as the booklet's tables do.
  return { cents: Math.round((base + rate * (net - over)) / p + 1e-9) * 100 + w.extraCents };
}

// ---- Vermont: percentage method tables (GB-1210-2026) --------------------------------------------
/** Per period, dollars: one allowance, then [over, base, rate] rows for single and married. */
const VT_RATES = [0, 0.0335, 0.066, 0.076, 0.0875];
const vtRows = (overs: readonly number[], bases: readonly number[]) => overs.map((o, k) => [o, bases[k]!, VT_RATES[k]!] as const);
const VERMONT: Record<PayFrequency, { allowance: number; single: (readonly [number, number, number])[]; married: (readonly [number, number, number])[] }> = {
  weekly: { allowance: 103.85, single: vtRows([0, 75, 1051, 2438, 5004], [0, 0, 32.7, 124.24, 319.25]), married: vtRows([0, 226, 1855, 4164, 6227], [0, 0, 54.57, 206.96, 363.75]) },
  biweekly: { allowance: 207.69, single: vtRows([0, 151, 2103, 4876, 10009], [0, 0, 65.39, 248.41, 638.52]), married: vtRows([0, 453, 3711, 8328, 12455], [0, 0, 109.14, 413.87, 727.52]) },
  semimonthly: { allowance: 225, single: vtRows([0, 164, 2278, 5282, 10843], [0, 0, 70.82, 269.08, 691.72]), married: vtRows([0, 491, 4020, 9022, 13493], [0, 0, 118.22, 448.35, 788.15]) },
  monthly: { allowance: 450, single: vtRows([0, 327, 4556, 10565, 21685], [0, 0, 141.67, 538.27, 1383.39]), married: vtRows([0, 981, 8040, 18044, 26985], [0, 0, 236.48, 896.74, 1576.26]) },
};
function vermont(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Vermont", year(i.payDate));
  const w = i.stateW4;
  if (w.onFile && w.exempt) return { cents: 0 };
  const f = i.federalW4;
  // Without a W-4VT, the federal W-4 is used, plus 30% of its extra withholding (GB-1210).
  const married = w.onFile ? w.status === "mfj" : f.filingStatus === "married";
  const allowances = w.onFile ? w.allowances : f.form === "2019" ? f.allowances : 0;
  const extra = w.onFile ? w.extraCents : round(f.extraCents * 0.3);
  const t = VERMONT[i.frequency];
  const net = (i.wagesCents - allowances * $c(t.allowance)) / 100;
  const row = [...(married ? t.married : t.single)].reverse().find(([over]) => net > over);
  const tax = row ? row[1] + row[2] * (net - row[0]) : 0;
  return { cents: round(tax * 100) + extra };
}

// ---- Connecticut: TPG-211 withholding calculation rules (2026, unchanged from 2025) ---------------
export type CtCode = "A" | "B" | "C" | "D" | "F";
/** Table A: [full exemption, salary it starts shrinking after]; $1,000 less per $1,000 over (code D: none). */
const CT_EXEMPTION: Record<CtCode, readonly [number, number]> = { A: [12_000, 24_000], B: [19_000, 38_000], C: [24_000, 48_000], D: [0, 0], F: [15_000, 30_000] };
/** Table B: [over, base, rate] on taxable income. Codes A, D and F share the first. */
const CT_TAX: Record<"ADF" | "B" | "C", readonly (readonly [number, number, number])[]> = {
  ADF: [[0, 0, 0.02], [10_000, 200, 0.045], [50_000, 2_000, 0.055], [100_000, 4_750, 0.06], [200_000, 10_750, 0.065], [250_000, 14_000, 0.069], [500_000, 31_250, 0.0699]],
  B: [[0, 0, 0.02], [16_000, 320, 0.045], [80_000, 3_200, 0.055], [160_000, 7_600, 0.06], [320_000, 17_200, 0.065], [400_000, 22_400, 0.069], [800_000, 50_000, 0.0699]],
  C: [[0, 0, 0.02], [20_000, 400, 0.045], [100_000, 4_000, 0.055], [200_000, 9_500, 0.06], [400_000, 21_500, 0.065], [500_000, 28_000, 0.069], [1_000_000, 62_500, 0.0699]],
};
/** Table C: the 2% phase-out add-back: [starts after, step, amount per step, most]. */
const CT_ADD_BACK: Record<CtCode, readonly [number, number, number, number]> = { A: [50_250, 2_500, 25, 250], D: [50_250, 2_500, 25, 250], B: [78_500, 4_000, 40, 400], C: [100_500, 5_000, 50, 500], F: [56_500, 5_000, 25, 250] };
/** Table D: tax recapture, as [over, base, step, per step] pieces (the amount is base + per step for each step started over). */
const CT_RECAPTURE: Record<"ADF" | "B" | "C", readonly (readonly [number, number, number, number])[]> = {
  ADF: [[0, 0, 1, 0], [105_000, 0, 5_000, 25], [150_000, 250, 1, 0], [200_000, 250, 5_000, 90], [345_000, 2_950, 1, 0], [500_000, 2_950, 5_000, 50], [540_000, 3_400, 1, 0]],
  B: [[0, 0, 1, 0], [168_000, 0, 8_000, 40], [240_000, 400, 1, 0], [320_000, 400, 8_000, 140], [552_000, 4_600, 1, 0], [800_000, 4_600, 8_000, 80], [864_000, 5_320, 1, 0]],
  C: [[0, 0, 1, 0], [210_000, 0, 10_000, 50], [300_000, 500, 1, 0], [400_000, 500, 10_000, 180], [690_000, 5_900, 1, 0], [1_000_000, 5_900, 10_000, 100], [1_080_000, 6_800, 1, 0]],
};
/** Table E: personal tax credit, [salary up to, decimal] (code D: none). */
const ctCredits = (uppers: readonly number[]) => {
  const d = [0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.35, 0.3, 0.25, 0.2, 0.15, 0.14, 0.13, 0.12, 0.11, 0.1, 0.09, 0.08, 0.07, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01];
  return [...uppers.map((u, k) => [u, d[k]!] as const), [Infinity, 0] as const];
};
const CT_CREDIT: Record<"A" | "B" | "C" | "F", readonly (readonly [number, number])[]> = {
  A: ctCredits([15000, 15500, 16000, 16500, 17000, 17500, 18000, 18500, 20000, 20500, 21000, 21500, 25000, 25500, 26000, 26500, 27000, 48000, 48500, 49000, 49500, 50000, 50500, 51000, 51500, 52000, 52500]),
  B: ctCredits([24000, 24500, 25000, 25500, 26000, 26500, 27000, 27500, 34000, 34500, 35000, 35500, 44000, 44500, 45000, 45500, 46000, 74000, 74500, 75000, 75500, 76000, 76500, 77000, 77500, 78000, 78500]),
  C: ctCredits([30000, 30500, 31000, 31500, 32000, 32500, 33000, 33500, 40000, 40500, 41000, 41500, 50000, 50500, 51000, 51500, 52000, 96000, 96500, 97000, 97500, 98000, 98500, 99000, 99500, 100000, 100500]),
  F: ctCredits([18800, 19300, 19800, 20300, 20800, 21300, 21800, 22300, 25000, 25500, 26000, 26500, 31300, 31800, 32300, 32800, 33300, 60000, 60500, 61000, 61500, 62000, 62500, 63000, 63500, 64000, 64500]),
};
const stepsOver = (x: number, from: number, step: number) => (x > from ? Math.ceil((x - from) / step) : 0);
/** Connecticut's table lookups (Tables A, C, D and E) for a yearly salary and withholding code. Exported so tests can check them line by line against TPG-211. */
export function connecticutTables(salary: number, code: CtCode) {
  const [full, from] = CT_EXEMPTION[code];
  const exemption = Math.max(0, full - 1_000 * stepsOver(salary, from, 1_000));
  const [abFrom, abStep, abEach, abMost] = CT_ADD_BACK[code];
  const addBack = Math.min(abMost, abEach * stepsOver(salary, abFrom, abStep));
  const group = code === "B" ? "B" : code === "C" ? "C" : "ADF";
  const [rOver, rBase, rStep, rEach] = [...CT_RECAPTURE[group]].reverse().find(([o]) => salary > o) ?? CT_RECAPTURE[group][0]!;
  const recapture = rBase + rEach * stepsOver(salary, rOver, rStep);
  const credit = code === "D" ? 0 : CT_CREDIT[code].find(([upTo]) => salary <= upTo)![1];
  return { exemption, addBack, recapture, credit };
}
/** Connecticut's yearly withholding (before extra) for a yearly salary and withholding code, in dollars. */
export function connecticutAnnual(salary: number, code: CtCode): number {
  const { exemption, addBack, recapture, credit } = connecticutTables(salary, code);
  const taxable = salary - exemption;
  if (taxable <= 0) return 0;
  const group = code === "B" ? "B" : code === "C" ? "C" : "ADF";
  const [over, base, rate] = [...CT_TAX[group]].reverse().find(([o]) => taxable > o)!;
  return (base + rate * (taxable - over) + addBack + recapture) * (1 - credit);
}
function connecticut(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Connecticut", year(i.payDate));
  const w = i.stateW4;
  // Without a CT-W4: a flat 6.99%, no exemption.
  if (!w.onFile) return { cents: round(i.wagesCents * 0.0699) };
  if (w.exempt) return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  const annual = connecticutAnnual((i.wagesCents * p) / 100, (w.status || "D") as CtCode);
  return { cents: round((annual * 100) / p) + w.extraCents };
}

// ---- West Virginia: percentage method (IT-100.2A, March 2026) -----------------------------------
const WV_RATES = [0.0211, 0.0281, 0.0316, 0.0422, 0.0458];
const wvRows = (overs: readonly number[], bases: readonly number[]) => overs.map((o, k) => [o, bases[k]!, WV_RATES[k]!] as const);
/** Per period: one exemption, and [over, base, rate] rows for "two earners/two or more jobs" (the default) and the optional "one earner/one job". */
const WEST_VIRGINIA: Record<PayFrequency, { exemption: number; two: (readonly [number, number, number])[]; one: (readonly [number, number, number])[] }> = {
  weekly: { exemption: 38.46, two: wvRows([0, 144, 361, 577, 866], [0, 3.04, 9.13, 15.95, 28.14]), one: wvRows([0, 192, 481, 769, 1154], [0, 4.05, 12.17, 21.27, 37.52]) },
  biweekly: { exemption: 76.92, two: wvRows([0, 289, 722, 1154, 1731], [0, 6.09, 18.25, 31.9, 56.27]), one: wvRows([0, 385, 962, 1538, 2308], [0, 8.12, 24.34, 42.54, 75.03]) },
  semimonthly: { exemption: 83.33, two: wvRows([0, 313, 782, 1250, 1875], [0, 6.6, 19.77, 34.58, 60.95]), one: wvRows([0, 417, 1042, 1667, 2500], [0, 8.8, 26.36, 46.11, 81.26]) },
  monthly: { exemption: 166.67, two: wvRows([0, 625, 1562, 2500, 3750], [0, 13.18, 39.53, 69.15, 121.91]), one: wvRows([0, 833, 2083, 3333, 5000], [0, 17.58, 52.7, 92.2, 162.55]) },
};
function westVirginia(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("West Virginia", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "two" };
  if (w.exempt) return { cents: 0 };
  const t = WEST_VIRGINIA[i.frequency];
  const taxable = (i.wagesCents - w.allowances * $c(t.exemption)) / 100;
  if (taxable <= 0) return { cents: w.extraCents };
  const [over, base, rate] = [...(w.status === "one" ? t.one : t.two)].reverse().find(([o]) => taxable > o)!;
  return { cents: round((base + rate * (taxable - over)) * 100) + w.extraCents };
}

// ---- Missouri: 2026 Withholding Tax Formula (yearly) ---------------------------------------------
/** Yearly [over, tax so far, rate]: $1,348 bands; the formula's example rounds each band's tax to the dollar. */
const MISSOURI: readonly (readonly [number, number, number])[] = [
  [1_348, 0, 0.02], [2_696, 27, 0.025], [4_044, 61, 0.03], [5_392, 101, 0.035], [6_740, 148, 0.04], [8_088, 202, 0.045], [9_436, 263, 0.047],
];
const MO_DEDUCTION: Record<string, number> = { single: 16_100, married: 32_200, head: 24_150 };
function missouri(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Missouri", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  // Line 3: "only withhold the amount indicated", unless it's more than the pay (Form 4282).
  if (w.allowanceCents > 0 && w.allowanceCents <= i.wagesCents) return { cents: w.allowanceCents };
  const p = PERIODS_PER_YEAR[i.frequency];
  const taxable = (i.wagesCents * p) / 100 - (MO_DEDUCTION[w.status] ?? MO_DEDUCTION.single!);
  const row = [...MISSOURI].reverse().find(([over]) => taxable > over);
  const yearly = row ? row[1] + row[2] * (taxable - row[0]) : 0;
  // "Round the amounts that you withhold ... to the nearest whole dollar."
  return { cents: Math.round(yearly / p + 1e-9) * 100 + w.extraCents };
}

// ---- Louisiana: R-1306 (1/26) computer formula, 3.09% ---------------------------------------------
const LA_DEDUCTION: Record<string, number> = { none: 0, single: 12_875, married: 25_750 };
function louisiana(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Louisiana", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "none" };
  if (w.exempt) return { cents: 0 };
  // The example rounds the deduction per period to the cent (12,875 / 52 = 247.60).
  const deduction = round((LA_DEDUCTION[w.status] ?? 0) * 100 / PERIODS_PER_YEAR[i.frequency]);
  const tax = round(Math.max(0, i.wagesCents - deduction) * 0.0309);
  // Line 7: an increase or decrease each pay period, never below zero.
  return { cents: Math.max(0, tax + w.extraCents - w.allowanceCents) };
}

// ---- Nebraska: Circular EN percentage method tables ------------------------------------------------
type NeTable = { allowance: number; single: readonly (readonly [number, number, number])[]; married: readonly (readonly [number, number, number])[] };
const neRows = (rates: readonly number[], rows: readonly (readonly [number, number])[]) => rows.map(([over, base], k) => [over, base, rates[k]!] as const);
const NE_RATES: Record<number, readonly number[]> = { 2026: [0.0226, 0.0322, 0.0421, 0.0435, 0.0448, 0.046], 2027: [0.0226, 0.0322, 0.0369, 0.0381, 0.0393, 0.0403] };
const ne = (y: number, allowance: number, single: readonly (readonly [number, number])[], married: readonly (readonly [number, number])[]): NeTable => ({ allowance, single: neRows(NE_RATES[y]!, single), married: neRows(NE_RATES[y]!, married) });
const NEBRASKA: Record<number, Record<PayFrequency, NeTable>> = {
  2026: {
    weekly: ne(2026, 46.92, [[66, 0], [129, 1.42], [419, 10.76], [608, 18.72], [772, 25.85], [1449, 56.18]], [[158, 0], [250, 2.08], [623, 14.09], [969, 28.66], [1203, 38.84], [1595, 56.4]]),
    biweekly: ne(2026, 93.85, [[132, 0], [258, 2.85], [839, 21.56], [1216, 37.43], [1543, 51.65], [2899, 112.4]], [[315, 0], [500, 4.18], [1246, 28.2], [1938, 57.33], [2405, 77.64], [3189, 112.76]]),
    semimonthly: ne(2026, 101.67, [[143, 0], [280, 3.1], [909, 23.35], [1317, 40.53], [1672, 55.97], [3140, 121.74]], [[341, 0], [542, 4.54], [1350, 30.56], [2100, 62.14], [2605, 84.11], [3455, 122.19]]),
    monthly: ne(2026, 203.33, [[286, 0], [559, 6.17], [1818, 46.71], [2634, 81.06], [3344, 111.95], [6281, 243.53]], [[683, 0], [1084, 9.06], [2700, 61.1], [4200, 124.25], [5211, 168.23], [6910, 244.35]]),
  },
  2027: {
    weekly: ne(2027, 48.27, [[68, 0], [133, 1.47], [432, 11.1], [626, 18.26], [794, 24.66], [1492, 52.09]], [[162, 0], [258, 2.17], [642, 14.53], [998, 27.67], [1238, 36.81], [1642, 52.69]]),
    biweekly: ne(2027, 96.54, [[136, 0], [266, 2.94], [863, 22.16], [1252, 36.51], [1589, 49.35], [2984, 104.17]], [[324, 0], [515, 4.32], [1283, 29.05], [1996, 55.36], [2476, 73.65], [3283, 105.37]]),
    semimonthly: ne(2027, 104.58, [[147, 0], [288, 3.19], [935, 24.02], [1356, 39.55], [1721, 53.46], [3233, 112.88]], [[351, 0], [558, 4.68], [1390, 31.47], [2162, 59.96], [2682, 79.77], [3557, 114.16]]),
    monthly: ne(2027, 209.17, [[294, 0], [576, 6.37], [1871, 48.07], [2712, 79.1], [3443, 106.95], [6466, 225.75]], [[703, 0], [1116, 9.33], [2780, 62.91], [4324, 119.88], [5364, 159.5], [7114, 228.28]]),
  },
};
function nebraska(i: StateTaxInput): StateTaxResult {
  const tables = NEBRASKA[numbersYear(i)];
  if (!tables) return notYet("Nebraska", year(i.payDate));
  const s = i.stateW4;
  if (s.onFile && s.exempt) return { cents: 0 };
  const f = i.federalW4;
  // Without a W-4N: a pre-2020 federal W-4's marital status and allowances; otherwise single, none.
  const married = s.onFile ? s.status === "married" : f.form === "2019" && f.filingStatus === "married";
  const allowances = s.onFile ? s.allowances : f.form === "2019" ? f.allowances : 0;
  const t = tables[i.frequency];
  const net = (i.wagesCents - allowances * $c(t.allowance)) / 100;
  const row = [...(married ? t.married : t.single)].reverse().find(([over]) => net > over);
  const tax = row ? round((row[1] + row[2] * (net - row[0])) * 100) : 0;
  return { cents: tax + (s.onFile ? s.extraCents : 0) };
}

// ---- Montana: withholding tax formula (2026 guide) -------------------------------------------------
/** Per period: [start of 4.7%, start of 5.65%, tax at that point], for the 1a/line 2, 1b and 1c tables. */
const MONTANA: Record<"single" | "mfj" | "head", Record<PayFrequency, readonly [number, number, number]>> = {
  single: { weekly: [310, 1223, 43], biweekly: [619, 2446, 86], semimonthly: [671, 2650, 94], monthly: [1342, 5300, 187] },
  mfj: { weekly: [619, 2446, 86], biweekly: [1238, 4892, 172], semimonthly: [1342, 5300, 187], monthly: [2683, 10600, 372] },
  head: { weekly: [464, 1835, 65], biweekly: [929, 3669, 129], semimonthly: [1006, 3975, 140], monthly: [2013, 7950, 280] },
};
function montana(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Montana", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.exempt) return { cents: 0 };
  // Line 4: "The amount on this line will be withheld."
  if (w.allowanceCents > 0) return { cents: w.allowanceCents };
  const [low, high, base] = MONTANA[w.status === "mfj" || w.status === "head" ? w.status : "single"][i.frequency];
  const g = i.wagesCents / 100;
  const tax = g >= high ? base + 0.0565 * (g - high) : g > low ? 0.047 * (g - low) : 0;
  // The guide says "rounded up to the nearest dollar"; its nine examples round to the nearest dollar.
  return { cents: Math.round(tax + 1e-9) * 100 + w.extraCents };
}

// ---- Oregon: Withholding Tax Formulas (Rev. 12-31-25), statewide transit tax and Paid Leave Oregon ----
/** 2026: statewide transit tax 0.1% of all wages; Paid Leave Oregon, the employee's 60% of 1%, up to the Social Security wage base. */
export const OR_STT_2026 = 0.001;
export const OR_PAID_LEAVE_2026 = { rate: 0.006, baseCents: 184_500_00 };
/** Federal tax the formula may subtract, by yearly wages (single and married phase-outs). */
const orFederalCap = (wages: number, married: boolean) => {
  if (wages < 50_000) return 8_750;
  const start = married ? 250_000 : 125_000;
  const step = married ? 10_000 : 5_000;
  if (wages < start) return 8_750;
  return Math.max(0, 7_000 - Math.floor((wages - start) / step) * 1_750);
};
function oregon(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Oregon", year(i.payDate));
  const deductions: StateDeduction[] = [
    { label: "Oregon statewide transit tax", cents: round(i.wagesCents * OR_STT_2026) },
    { label: "Paid Leave Oregon", cents: round(underBase(i, OR_PAID_LEAVE_2026.baseCents) * OR_PAID_LEAVE_2026.rate) },
  ];
  const s = i.stateW4;
  const f = i.federalW4;
  if (s.onFile && s.exempt) return { cents: 0, deductions };
  // No OR-W-4 and no federal W-4 from before 2020: 8% of wages (HB 2119; OR-W-4 instructions).
  if (!s.onFile && f.form !== "2019") return { cents: round(i.wagesCents * 0.08), deductions };
  if (i.wagesCents <= 0) return { cents: s.onFile ? s.extraCents : 0, deductions };
  const status = s.onFile ? s.status : f.filingStatus === "married" ? "married" : "single";
  let allowances = s.onFile ? s.allowances : f.allowances;
  const marriedBox = status === "married";
  // More than 10 allowances: single with none (Combined Payroll Tax Report 2026, page 19).
  const tooMany = allowances > 10;
  const p = PERIODS_PER_YEAR[i.frequency];
  const wages = (i.wagesCents * p) / 100;
  const fy = federalYear(year(i.payDate));
  const federalCents = i.federalTaxCents ?? (fy ? federalIncomeTax(fy, i.wagesCents, i.frequency, f) : 0);
  // "Single with 3 or more allowances, or married" use the married brackets and deduction.
  const marriedTable = !tooMany && (marriedBox || allowances >= 3);
  if (tooMany || (marriedBox ? wages > 200_000 : wages > 100_000)) allowances = 0;
  const federal = Math.min((federalCents * p) / 100, orFederalCap(wages, marriedBox && !tooMany));
  const base = Math.max(0, wages - federal - (marriedTable ? 5_820 : 2_910));
  let tax: number;
  if (wages < 50_000) {
    tax = marriedTable
      ? base <= 9_100 ? 263 + base * 0.0475 : base <= 22_800 ? 695 + (base - 9_100) * 0.0675 : 1_620 + (base - 22_800) * 0.0875
      : base <= 4_550 ? 263 + base * 0.0475 : base <= 11_400 ? 479 + (base - 4_550) * 0.0675 : 941 + (base - 11_400) * 0.0875;
  } else {
    tax = marriedTable
      ? base < 250_000 ? 1_357 + (base - 22_800) * 0.0875 : 21_237 + (base - 250_000) * 0.099
      : base < 125_000 ? 678 + (base - 11_400) * 0.0875 : 10_618 + (base - 125_000) * 0.099;
  }
  const yearly = Math.max(0, tax - 263 * allowances);
  // "The tax for the pay period may be rounded to the nearest dollar": the app does, as the examples do.
  return { cents: Math.round(yearly / p + 1e-9) * 100 + (s.onFile ? s.extraCents : 0), deductions };
}

// ---- Hawaii: Booklet A (Rev. 2025), Appendix Part 1, annualized method --------------------------
const HAWAII: Record<"single" | "married", readonly (readonly [number, number, number])[]> = {
  single: [[0, 0, 0.014], [9_600, 134, 0.032], [14_400, 288, 0.055], [19_200, 552, 0.064], [24_000, 859, 0.068], [36_000, 1_675, 0.072], [48_000, 2_539, 0.076], [125_000, 8_391, 0.079]],
  married: [[0, 0, 0.014], [19_200, 269, 0.032], [28_800, 576, 0.055], [38_400, 1_104, 0.064], [48_000, 1_718, 0.068], [72_000, 3_350, 0.072], [96_000, 5_078, 0.076], [250_000, 16_782, 0.079]],
};
function hawaii(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Hawaii", year(i.payDate));
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, status: "single" };
  if (w.status === "disabled") return { cents: 0 };
  const p = PERIODS_PER_YEAR[i.frequency];
  // Yearly pay less $1,144 per allowance and the $4,350 extra lump sum allowance.
  const net = (i.wagesCents * p) / 100 - w.allowances * 1_144 - 4_350;
  if (net <= 0) return { cents: w.extraCents };
  const [over, base, rate] = [...HAWAII[w.status === "married" ? "married" : "single"]].reverse().find(([o]) => net > o)!;
  const yearlyCents = round((base + rate * (net - over)) * 100);
  return { cents: round(yearlyCents / p) + w.extraCents };
}

// ---- Indiana: Departmental Notice #1 (effective October 1, 2026), state 2.95% and county tax ----
/** Boone County's rate changed on October 1, 2026; the earlier rate isn't in the app. Every other county's rate was the same all year. */
const IN_CHANGED_OCT_2026 = new Set(["06"]);
function indiana(i: StateTaxInput): StateTaxResult {
  if (numbersYear(i) !== 2026) return notYet("Indiana", year(i.payDate));
  const county = i.stateW4.locality;
  if (!county) return { problem: "Choose the person's Indiana county (as of January 1) on their payroll page." };
  const c = INDIANA_COUNTIES.find(([code]) => code === county);
  if (county !== "none" && !c) return { problem: "Choose the person's Indiana county (as of January 1) from the list." };
  if (IN_CHANGED_OCT_2026.has(county) && i.periodStart < "2026-10-01") return { problem: `${c![1]} County's rate changed on October 1, 2026, and the app only has the new rate. Pay periods starting before then can't be figured in the app.` };
  const w = i.stateW4.onFile ? i.stateW4 : { ...NO_STATE_W4, locality: county };
  const p = PERIODS_PER_YEAR[i.frequency];
  // Each table's deduction constant is rounded to the cent and then added (Tables A, B, B and C).
  const constant = (count: number, dollars: number) => round((count * dollars * 100) / p);
  const deduction = constant(w.allowances, 1_000) + constant(w.allowances2, 1_500) + constant(w.allowances3, 1_500) + constant(w.allowances4, 3_000);
  const taxable = Math.max(0, i.wagesCents - deduction);
  const deductions: StateDeduction[] = c ? [{ label: "Indiana county income tax", cents: round(taxable * c[2]) + w.localExtraCents }] : [];
  return { cents: round(taxable * 0.0295) + w.extraCents, deductions };
}

const RULES: Record<string, (i: StateTaxInput) => StateTaxResult> = {
  AZ: arizona, MA: massachusetts, CA: california, CT: connecticut, GA: georgia, HI: hawaii, IA: iowa, ID: idaho, IL: illinois, IN: indiana, KS: kansas, LA: louisiana, MI: michigan, MN: minnesota, MO: missouri, MS: mississippi, MT: montana,
  NC: northCarolina, ND: northDakota, NE: nebraska, NJ: newJersey, NM: newMexico, NY: newYork, OK: oklahoma, OR: oregon, SC: southCarolina, UT: utah, VA: virginia, VT: vermont, WI: wisconsin, WV: westVirginia,
};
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
  if (!f) return null;
  if (w.locality && !f.localities?.some((l) => l.id === w.locality)) return "Choose where they live or work from the list.";
  if (f.localityRequired && !w.locality) return `Choose their ${(f.localityLabel ?? "local income tax").replace(/ \(.*\)$/, "")}.`;
  if (!w.onFile) return null;
  if (f.statuses.length && !f.statuses.some((s) => s.id === w.status)) return `Choose the ${f.statusLabel ? f.statusLabel.replace(/ \(.*\)$/, "").toLowerCase() : "filing status"} from their ${f.form}.`;
  if ([w.allowances, w.allowances2, w.allowances3, w.allowances4].some((n) => n < 0 || n > 99 || !Number.isInteger(n))) return "Allowances are whole numbers from 0 to 99.";
  if (code === "AZ" && !w.exempt && !AZ_PERCENTS.includes(w.percentBps as (typeof AZ_PERCENTS)[number])) return "Choose the percentage they checked on Form A-4.";
  if (w.extraCents < 0 || w.allowanceCents < 0 || w.localExtraCents < 0) return "Amounts can't be negative.";
  if (code === "MA" && w.allowances2 > 2) return "Blind exemptions are 0, 1 or 2 (the employee and their spouse).";
  if (w.rateTable && (code !== "NJ" || !["A", "B", "C", "D", "E"].includes(w.rateTable))) return "Choose the rate table (A to E) from their NJ-W4, or None.";
  return null;
}
