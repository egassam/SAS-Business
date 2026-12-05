import { describe, expect, it } from "vitest";
import { DEFAULT_W4, federalIncomeTax, federalYear, type FederalW4, type PayFrequency } from "../src/payroll.js";
import { NO_STATE_W4, STATE_FORMS, connecticutTables, stateDateProblem, stateW4Problem, stateWithholding, type StateW4 } from "../src/payroll-state-tax.js";

const $ = (d: number) => Math.round(d * 100);
function tax(code: string, frequency: PayFrequency, wages: number, w: Partial<StateW4> = {}, opts: { payDate?: string; periodStart?: string; federal?: Partial<FederalW4> } = {}) {
  const r = stateWithholding({
    code,
    payDate: opts.payDate ?? "2026-12-18",
    periodStart: opts.periodStart ?? "2026-12-01",
    frequency,
    wagesCents: $(wages),
    federalW4: { ...DEFAULT_W4, ...opts.federal },
    stateW4: { ...NO_STATE_W4, onFile: true, ...w },
  });
  if (!r || r.problem !== undefined) throw new Error(r?.problem ?? "not ready");
  return r.cents / 100;
}
const noForm = (code: string, frequency: PayFrequency, wages: number) => tax(code, frequency, wages, { onFile: false });

describe("North Carolina (NC-30 2026)", () => {
  it("matches the NC-30 example: $450 weekly, single, 2 allowances is $4", () => {
    expect(tax("NC", "weekly", 450, { status: "single", allowances: 2 })).toBe(4);
  });
  it("uses the head-of-household deduction, adds extra, and defaults to single with no allowances", () => {
    // 2000×26 − 19,125 = 32,875 × 0.0409 / 26 = 51.71 → $52.
    expect(tax("NC", "biweekly", 2000, { status: "head", extraCents: $(10) })).toBe(62);
    // 2000×26 − 12,750 = 39,250 × 0.0409 / 26 = 61.74 → $62.
    expect(noForm("NC", "biweekly", 2000)).toBe(62);
    expect(tax("NC", "biweekly", 2000, { status: "single", exempt: true })).toBe(0);
  });
});

describe("Illinois (IL-700-T 2026)", () => {
  it("matches the IL-700-T example: $800 weekly, 2 basic and 2 additional allowances is $32.13", () => {
    expect(tax("IL", "weekly", 800, { allowances: 2, allowances2: 2 })).toBe(32.13);
  });
  it("without an IL-W-4, withholds 4.95% of all wages", () => {
    expect(noForm("IL", "weekly", 800)).toBe(39.6);
  });
});

describe("Arizona (Form A-4 2026)", () => {
  it("withholds the chosen percentage plus extra, 2.0% without a form, and zero when elected", () => {
    expect(tax("AZ", "biweekly", 1500, { percentBps: 250, extraCents: $(5) })).toBe(42.5);
    expect(noForm("AZ", "biweekly", 1500)).toBe(30);
    expect(tax("AZ", "biweekly", 1500, { exempt: true })).toBe(0);
  });
});

describe("Iowa (withholding formula 2026)", () => {
  it("matches the formula's examples", () => {
    expect(tax("IA", "biweekly", 2100, { status: "other", allowanceCents: $(40) })).toBe(59.26);
    expect(tax("IA", "biweekly", 2100, { status: "mfj_one", allowanceCents: $(80) })).toBe(38.72);
    expect(tax("IA", "biweekly", 2100, { status: "head", allowanceCents: $(160) })).toBe(45.15);
    expect(tax("IA", "monthly", 5000, { status: "other", allowanceCents: $(40) })).toBe(145.5);
  });
});

describe("Utah (Publication 14)", () => {
  it("matches the Rev. 4/26 examples, for pay periods from June 1, 2026", () => {
    expect(tax("UT", "weekly", 400)).toBe(12);
    expect(tax("UT", "biweekly", 2600)).toBe(116);
    expect(tax("UT", "semimonthly", 1200, {}, { federal: { filingStatus: "married" } })).toBe(18);
    expect(tax("UT", "monthly", 7800, {}, { federal: { filingStatus: "married" } })).toBe(347);
  });
  it("uses Rev. 4/25 for pay periods that started before June 1, 2026", () => {
    // 2600 × 0.045 = 117; (2600 − 350) × 0.013 = 29.25 → 29; 17 − 29 < 0 → 0; 117.
    expect(tax("UT", "biweekly", 2600, {}, { payDate: "2026-05-29", periodStart: "2026-05-16" })).toBe(117);
  });
  it("uses the federal W-4 and has no state form of its own", () => {
    expect(STATE_FORMS.UT!.form).toBeNull();
    expect(noForm("UT", "weekly", 400)).toBe(12);
  });
});

describe("Georgia (Employer's Tax Guide, revised September 2026)", () => {
  it("matches the guide's examples", () => {
    expect(tax("GA", "semimonthly", 2000, { status: "mfj_one", allowances: 1 })).toBe(27.03);
    expect(tax("GA", "biweekly", 935, { status: "head", allowances: 2 })).toBe(0);
  });
  it("refuses pay dates before the 4.99% rate took effect, and years not published", () => {
    expect(stateDateProblem("GA", "2026-05-10")).toMatch(/May 11, 2026/);
    expect(stateDateProblem("GA", "2026-05-11")).toBeNull();
    expect(stateDateProblem("IL", "2027-01-08")).toMatch(/2027/);
    expect(stateDateProblem("TX", "2027-01-08")).toBeNull();
  });
});

describe("state form checks", () => {
  it("asks for a status and a valid A-4 percentage", () => {
    expect(stateW4Problem("NC", { ...NO_STATE_W4, onFile: true, status: "" })).toMatch(/filing status/);
    expect(stateW4Problem("AZ", { ...NO_STATE_W4, onFile: true, percentBps: 275 })).toMatch(/percentage/);
    expect(stateW4Problem("AZ", { ...NO_STATE_W4, onFile: true, percentBps: 350 })).toBeNull();
    expect(stateW4Problem("IL", { ...NO_STATE_W4, onFile: true, allowances: -1 })).toMatch(/whole numbers/);
  });
});

function full(code: string, frequency: PayFrequency, wages: number, w: Partial<StateW4> = {}, ytd = 0) {
  const r = stateWithholding({ code, payDate: "2026-12-18", periodStart: "2026-12-01", frequency, wagesCents: $(wages), ytdWagesCents: $(ytd), federalW4: DEFAULT_W4, stateW4: { ...NO_STATE_W4, onFile: true, ...w } });
  if (!r) throw new Error("not ready");
  return r;
}
const line = (r: ReturnType<typeof full>, label: string) => r.deductions?.find((d) => d.label === label)?.cents;

describe("California (DE 44 2026)", () => {
  it("takes SDI from all pay, even under the low income exemption or when exempt", () => {
    expect(line(full("CA", "weekly", 210, { status: "single", allowances: 1 }), "California SDI")).toBe($(2.73));
    const ex = full("CA", "biweekly", 3000, { status: "single", exempt: true });
    expect(ex.cents).toBe(0);
    expect(line(ex, "California SDI")).toBe($(39));
  });
  it("without a DE 4, withholds as single with zero allowances", () => {
    // 1000 − 219 standard deduction = 781 → 1.1% to 426, 2.2% above: 4.69 + 7.81 = 12.50.
    expect(full("CA", "biweekly", 1000, { onFile: false }).cents).toBe($(12.5));
  });
});

describe("New York (NYS-50-T 2026)", () => {
  it("adds New York City tax for city residents, from the line 2 allowances, plus local extra", () => {
    const r = full("NY", "weekly", 400, { status: "single", allowances: 3, allowances2: 3, locality: "nyc", localExtraCents: $(1) });
    expect(r.cents).toBe($(8.01));
    expect(line(r, "New York City income tax")).toBe($(7.11));
    expect(line(full("NY", "weekly", 400, { status: "single", allowances: 3 }), "New York City income tax")).toBeUndefined();
  });
  it("caps DBL at 60 cents a week and paid family leave at $411.91 a year", () => {
    expect(line(full("NY", "monthly", 10000), "New York disability (DBL)")).toBe($(2.6));
    expect(line(full("NY", "monthly", 10000, {}, 90_000), "New York paid family leave")).toBe($(411.91 - 388.8));
    expect(line(full("NY", "monthly", 10000, {}, 100_000), "New York paid family leave")).toBe(0);
  });
  it("treats married-at-single-rate as single, and refuses Method III pay", () => {
    expect(full("NY", "weekly", 400, { status: "married_single", allowances: 3 }).cents).toBe($(8.01));
    expect(full("NY", "weekly", 30000, { status: "single" }).problem).toMatch(/top-rate method/);
  });
  it("checks the locality", () => {
    expect(stateW4Problem("NY", { ...NO_STATE_W4, onFile: true, status: "single", locality: "albany" })).toMatch(/where they live/);
    expect(stateW4Problem("NY", { ...NO_STATE_W4, onFile: true, status: "single", locality: "yonkers" })).toBeNull();
  });
});

describe("New Jersey, Virginia and Michigan (2026)", () => {
  it("New Jersey: line 3's rate table wins over the filing status; insurance stops at each wage base", () => {
    // Rate E, weekly $1,000, no allowances: 11.54 + (1,000 − 673) × 5.8% = 30.51.
    expect(full("NJ", "weekly", 1000, { status: "single", rateTable: "E" }).cents).toBe($(30.51));
    const r = full("NJ", "monthly", 5000, { status: "single" }, 42_800);
    expect(line(r, "New Jersey UI/WF/SWF")).toBe($(8.5));
    expect(line(r, "New Jersey disability (DI)")).toBe($(9.5));
    expect(line(full("NJ", "monthly", 5000, {}, 200_000), "New Jersey family leave (FLI)")).toBe(0);
    expect(stateW4Problem("NJ", { ...NO_STATE_W4, onFile: true, status: "single", rateTable: "F" })).toMatch(/rate table/);
  });
  it("Virginia withholds nothing when exempt and adds extra", () => {
    expect(full("VA", "weekly", 800, { allowances: 1, exempt: true }).cents).toBe(0);
    expect(full("VA", "weekly", 800, { allowances: 1, extraCents: $(5) }).cents).toBe($(35.35));
  });
  it("Michigan stops for a city income tax, even without an MI-W4", () => {
    expect(full("MI", "weekly", 500, { onFile: false, locality: "city" }).problem).toMatch(/city income tax/);
    expect(full("MI", "weekly", 500, { exempt: true }).cents).toBe(0);
  });
});

describe("Massachusetts (Circular M 2026)", () => {
  it("stops the Social Security and Medicare subtraction at $2,000 for the year, and the floor for exemptions", () => {
    // After $26,200 of wages, $2,000 has been subtracted: weekly $1,000, 0 exemptions → 5% of $1,000.
    expect(full("MA", "weekly", 1000, {}, 26_200).cents).toBe($(50));
    expect(full("MA", "weekly", 150, { allowances: 1 }).cents).toBe(0);
    expect(full("MA", "weekly", 150, { allowances: 0 }).cents).toBeGreaterThan(0);
  });
  it("takes PFML up to the $184,500 wage base and checks blind exemptions", () => {
    expect(line(full("MA", "monthly", 10_000, {}, 180_000), "Massachusetts paid family and medical leave")).toBe($(20.7));
    expect(stateW4Problem("MA", { ...NO_STATE_W4, onFile: true, status: "other", allowances2: 3 })).toMatch(/Blind/);
  });
});

describe("States batch 3: Idaho, Mississippi, Oklahoma, South Carolina", () => {
  it("Idaho: 5.3% over the threshold, whole dollars, from July 23, 2026 only", () => {
    // Idaho's example: single, $1,212 every 2 weeks: (1,212 − 619) × 5.3% = 31.43 → $31.
    expect(tax("ID", "biweekly", 1212, { status: "single", allowances: 4 })).toBe(31);
    // Married, weekly $1,000: (1,000 − 619) × 5.3% = 20.19 → $20, plus $5 extra.
    expect(tax("ID", "weekly", 1000, { status: "married", extraCents: $(5) })).toBe(25);
    expect(tax("ID", "weekly", 1000, { status: "married_single" })).toBe(37);
    expect(noForm("ID", "weekly", 1000)).toBe(37);
    expect(tax("ID", "weekly", 1000, { status: "single", exempt: true })).toBe(0);
    expect(stateDateProblem("ID", "2026-07-22")).toMatch(/July 23, 2026/);
    expect(stateDateProblem("ID", "2026-07-23")).toBeNull();
    expect(stateDateProblem("ID", "2027-01-08")).toMatch(/2027/);
  });
  it("Mississippi: exemption dollars and standard deduction by status, whole dollars", () => {
    // 605 × 52 = 31,460 − 2,300 = 29,160; 4% of 19,160 = 766.40 / 52 = 14.74 → $15 (the 2026 weekly table's $600–$610 row).
    expect(tax("MS", "weekly", 605, { status: "single" })).toBe(15);
    expect(noForm("MS", "weekly", 605)).toBe(15);
    // Married, one spouse working: 31,460 − 4,600 = 26,860 → 13.
    expect(tax("MS", "weekly", 605, { status: "married" })).toBe(13);
    // Under $10,000 taxable: nothing.
    expect(tax("MS", "monthly", 1000, { status: "single" })).toBe(0);
    expect(tax("MS", "weekly", 605, { status: "single", exempt: true })).toBe(0);
  });
  it("Oklahoma: allowances, brackets, rounding to the dollar", () => {
    expect(tax("OK", "semimonthly", 1825, { status: "married", allowances: 2 })).toBe(37);
    // Single, weekly, $230: 0.55 + 3.5% × (230 − 216) = 1.04 → $1.
    expect(tax("OK", "weekly", 230, { status: "single" })).toBe(1);
    expect(tax("OK", "weekly", 150, { status: "single" })).toBe(0);
    expect(noForm("OK", "weekly", 500)).toBe(13);
    expect(stateDateProblem("OK", "2027-01-08")).toMatch(/2027/);
  });
  it("South Carolina: 2026 and 2027 formulas", () => {
    expect(tax("SC", "weekly", 750, { allowances: 3 })).toBe(10.58);
    expect(tax("SC", "weekly", 1000, { allowances: 3 }, { payDate: "2027-01-08", periodStart: "2027-01-01" })).toBe(29.81);
    // 0% bracket: 1 allowance, monthly $500 → 6,000 − 5,000 − 600 = 400 → 0.
    expect(tax("SC", "monthly", 500, { allowances: 1 })).toBe(0);
    expect(stateDateProblem("SC", "2028-01-07")).toMatch(/2028/);
  });
});

describe("Kansas (KW-100, tables from July 1, 2024)", () => {
  it("matches KW-100's example and counts allowances as the wage bracket tables do", () => {
    expect(tax("KS", "semimonthly", 2000, { status: "joint", allowances: 3 })).toBe(41);
    // Married weekly $1,170 row: 0 to 3 allowances are $53, $43, $34, $32 in Kansas's table.
    expect([0, 1, 2, 3].map((n) => tax("KS", "weekly", 1170, { status: "joint", allowances: n }))).toEqual([53, 43, 34, 32]);
    // Single weekly $620 row: $29, $19, $17, $15.
    expect([0, 1, 2, 3].map((n) => tax("KS", "weekly", 620, { status: "single", allowances: n }))).toEqual([29, 19, 17, 15]);
    expect(noForm("KS", "weekly", 620)).toBe(29);
    expect(tax("KS", "weekly", 60, { status: "single" })).toBe(0);
    expect(tax("KS", "weekly", 620, { status: "single", exempt: true })).toBe(0);
    expect(tax("KS", "weekly", 620, { status: "single", extraCents: $(10) })).toBe(39);
    expect(stateDateProblem("KS", "2027-01-08")).toMatch(/2027/);
  });
});

describe("Wisconsin (W-166 1/26) and North Dakota (2026 booklet)", () => {
  it("Wisconsin: W-166's three examples, the shrinking deduction, and the defaults", () => {
    expect(tax("WI", "weekly", 350, { status: "single", allowances: 1 })).toBe(7.59);
    expect(tax("WI", "weekly", 500, { status: "single", allowances: 3 })).toBe(14.34);
    expect(tax("WI", "biweekly", 1000, { status: "married", allowances: 3 })).toBe(22.08);
    // Married at the Single rate uses the single deduction: same as single.
    expect(tax("WI", "weekly", 500, { status: "married_single", allowances: 3 })).toBe(14.34);
    // $80,000 a year single: no deduction; 1,045.04 + 5.3% × 54,480 = 3,932.48 / 52 = 75.62.
    expect(noForm("WI", "weekly", 80_000 / 52)).toBe(75.62);
    expect(tax("WI", "weekly", 500, { status: "single", exempt: true, extraCents: $(5) })).toBe(0);
  });
  it("North Dakota: federal W-4 filing status, or older W-4 allowances", () => {
    expect(tax("ND", "weekly", 1800, {}, { federal: { form: "2019", allowances: 2 } })).toBe(10);
    expect(tax("ND", "weekly", 1810, {}, { federal: { filingStatus: "head" } })).toBe(6);
    // Under the threshold: nothing. Over $258,450 a year single: 3,916.09 + 2.5% × 41,550 = 4,954.84 / 12 = 412.90 → $413.
    expect(tax("ND", "monthly", 4000)).toBe(0);
    expect(tax("ND", "monthly", 25_000)).toBe(413);
    // Older W-4, married, monthly $16,000: 180.41 + 2.5% × (16,000 − 14,044) = 229.31 → $229.
    expect(tax("ND", "monthly", 16_000, {}, { federal: { form: "2019", filingStatus: "married" } })).toBe(229);
  });
});

describe("New Mexico (FYI-104 Rev. 11/2025)", () => {
  it("uses the period tables by filing status, from a New Mexico W-4 copy or the federal W-4", () => {
    expect(tax("NM", "weekly", 1000, { status: "married", extraCents: $(20) })).toBe(41.8);
    expect(tax("NM", "weekly", 1000, { onFile: false }, { federal: { filingStatus: "married" } })).toBe(21.8);
    expect(tax("NM", "weekly", 1000, { onFile: false })).toBe(31.86); // 22.41 + 4.7% × 201
    // Top bracket, single monthly $20,000: 812.33 + 5.9% × 1,829 = 920.24.
    expect(tax("NM", "monthly", 20_000, { status: "single" })).toBe(920.24);
    expect(tax("NM", "monthly", 600, { status: "single" })).toBe(0);
    expect(tax("NM", "weekly", 1000, { status: "single", exempt: true })).toBe(0);
  });
});

describe("Minnesota (2026 booklet, computer formula)", () => {
  it("matches the 2026 weekly tables and the defaults", () => {
    expect([0, 1, 2].map((n) => tax("MN", "weekly", 805, { status: "single", allowances: n }))).toEqual([39, 33, 27]);
    expect(tax("MN", "weekly", 1205, { status: "married", allowances: 2 })).toBe(38);
    expect(tax("MN", "weekly", 1205, { status: "married_single", allowances: 2 })).toBe(tax("MN", "weekly", 1205, { status: "single", allowances: 2 }));
    expect(noForm("MN", "weekly", 805)).toBe(39);
    // Allowances worth more than the pay: nothing but the extra.
    expect(tax("MN", "weekly", 300, { status: "single", allowances: 3, extraCents: $(5) })).toBe(5);
    // Top bracket, single monthly $20,000: 240,000 → 14,315.27 + 9.85% × 32,150 = 17,482.05 / 12 = 1,456.84 → $1,457.
    expect(tax("MN", "monthly", 20_000, { status: "single" })).toBe(1457);
  });
});

describe("Vermont (GB-1210-2026)", () => {
  it("uses the W-4VT, or the federal W-4 with 30% of its extra", () => {
    expect(tax("VT", "weekly", 1800, { status: "mfj", allowances: 2 })).toBe(45.77);
    // Filing separately and married-at-single use the single table: 1,592.30 → 32.70 + 6.6% × 541.30 = 68.43.
    expect(tax("VT", "weekly", 1800, { status: "mfs", allowances: 2 })).toBe(68.43);
    expect(tax("VT", "weekly", 1800, { status: "married_single", allowances: 2 })).toBe(68.43);
    // The chart's $790–$805 single row ($24, $21, $17) at $797.50: 24.20, 20.72, 17.25.
    expect([0, 1, 2].map((n) => tax("VT", "weekly", 797.5, { status: "single", allowances: n }))).toEqual([24.2, 20.72, 17.25]);
    // No W-4VT, older federal W-4, single, 1 allowance, $20 extra → $6 extra.
    expect(tax("VT", "weekly", 797.5, { onFile: false }, { federal: { form: "2019", allowances: 1, extraCents: $(20) } })).toBe(26.72);
    expect(tax("VT", "weekly", 1800, { status: "single", exempt: true })).toBe(0);
  });
});

describe("Connecticut (TPG-211 2026) and West Virginia (IT-100.2A March 2026)", () => {
  it("Connecticut: table lines, codes, the flat rate without a CT-W4", () => {
    // Circular CT's weekly table, $711–$721 line, worked at $716: A to F.
    expect((["A", "B", "C", "D", "F"] as const).map((c) => tax("CT", "weekly", 716, { status: c }))).toEqual([24.67, 6.87, 3.31, 27.41, 19.22]);
    expect(tax("CT", "weekly", 995, { status: "A", extraCents: $(10) })).toBe(49.97);
    expect(noForm("CT", "weekly", 1000)).toBe(69.9);
    expect(tax("CT", "weekly", 1000, { status: "A", exempt: true })).toBe(0);
    // Low pay under the exemption: nothing.
    expect(tax("CT", "weekly", 200, { status: "A" })).toBe(0);
  });
  it("Connecticut: Tables A, C, D and E at their edges (TPG-211)", () => {
    expect(connecticutTables(24_000, "A").exemption).toBe(12_000);
    expect(connecticutTables(24_001, "A").exemption).toBe(11_000);
    expect(connecticutTables(35_001, "A").exemption).toBe(0);
    expect(connecticutTables(71_000, "C").exemption).toBe(1_000);
    expect(connecticutTables(52_750, "A").addBack).toBe(25);
    expect(connecticutTables(200_000, "B").addBack).toBe(400);
    expect(connecticutTables(150_000, "A").recapture).toBe(225);
    expect(connecticutTables(150_001, "A").recapture).toBe(250);
    expect(connecticutTables(345_000, "A").recapture).toBe(2_860);
    expect(connecticutTables(552_000, "B").recapture).toBe(4_460);
    expect(connecticutTables(2_000_000, "C").recapture).toBe(6_800);
    expect(connecticutTables(52_000, "A").credit).toBe(0.02);
    expect(connecticutTables(60_000, "F").credit).toBe(0.1);
    expect(connecticutTables(60_000, "D").credit).toBe(0);
  });
  it("West Virginia: two tables and exemptions", () => {
    expect([0, 1, 2].map((n) => tax("WV", "biweekly", 810, { status: "two", allowances: n }))).toEqual([21.03, 18.6, 16.41]);
    // One earner, weekly $1,200: 37.52 + 4.58% × 46 = 39.63.
    expect(tax("WV", "weekly", 1200, { status: "one" })).toBe(39.63);
    expect(noForm("WV", "weekly", 1200)).toBe(tax("WV", "weekly", 1200, { status: "two" }));
    expect(tax("WV", "weekly", 30, { status: "two", allowances: 1, extraCents: $(2) })).toBe(2);
  });
});

describe("Missouri, Louisiana, Nebraska and Montana (2026; Nebraska 2027)", () => {
  it("Missouri: standard deductions, brackets and line 3", () => {
    // $1,000 a month is under the $16,100 deduction.
    expect(tax("MO", "monthly", 1000, { status: "single" })).toBe(0);
    // Line 3 more than the pay: the standard calculation (Form 4282).
    expect(tax("MO", "weekly", 1000, { status: "single", allowanceCents: $(2000) })).toBe(29);
    expect(tax("MO", "weekly", 1000, { status: "single", extraCents: $(5) })).toBe(34);
    expect(tax("MO", "weekly", 1000, { status: "single", exempt: true })).toBe(0);
    expect(stateWithholding({ code: "MO", payDate: "2027-01-08", periodStart: "2027-01-01", frequency: "weekly", wagesCents: $(1000), federalW4: DEFAULT_W4, stateW4: { ...NO_STATE_W4, onFile: true, status: "single" } })?.problem).toMatch(/Missouri withholding for 2027/);
  });
  it("Louisiana: line 7 up and down, never below zero", () => {
    expect(tax("LA", "weekly", 700, { status: "single", extraCents: $(2) })).toBe(15.98);
    expect(tax("LA", "weekly", 100, { status: "single", allowanceCents: $(10) })).toBe(0);
    // $25,750 / 24 = $1,072.92 a period: $1,000 twice a month is under it.
    expect(tax("LA", "semimonthly", 1000, { status: "married" })).toBe(0);
    expect(stateW4Problem("LA", { ...NO_STATE_W4, onFile: true, status: "" })).toBe("Choose the standard deduction from their L-4.");
  });
  it("Nebraska: the federal W-4 fallback, top bracket and 2027", () => {
    // Pre-2020 federal W-4, married, 2 allowances: 805 − 93.84 = 711.16 → 14.09 + 4.21% × 88.16 = 17.80.
    expect(tax("NE", "weekly", 805, { onFile: false }, { federal: { form: "2019", filingStatus: "married", allowances: 2 } })).toBe(17.8);
    expect(tax("NE", "weekly", 2000, { status: "single" })).toBe(81.53);
    expect(tax("NE", "weekly", 805, { status: "single" }, { payDate: "2027-01-08", periodStart: "2027-01-01" })).toBe(25.09);
    expect(tax("NE", "weekly", 805, { status: "single", exempt: true })).toBe(0);
  });
  it("Montana: brackets, line 2, line 4 and extra", () => {
    // 187 + 5.65% × 700 = 226.55 → 227.
    expect(tax("MT", "monthly", 6000, { status: "single" })).toBe(227);
    expect(tax("MT", "weekly", 310, { status: "single" })).toBe(0);
    expect(tax("MT", "biweekly", 2950, { status: "both" })).toBe(tax("MT", "biweekly", 2950, { status: "single" }));
    expect(tax("MT", "weekly", 475, { status: "single", extraCents: $(5) })).toBe(13);
    expect(noForm("MT", "monthly", 3000)).toBe(78);
  });
});

describe("Oregon (150-206-436, 2026) and Hawaii (Booklet A, 2026)", () => {
  const or = (wages: number, w: Partial<StateW4>, federalTaxCents?: number, federal: Partial<FederalW4> = {}) =>
    stateWithholding({ code: "OR", payDate: "2026-12-18", periodStart: "2026-12-01", frequency: "weekly", wagesCents: $(wages), federalTaxCents, federalW4: { ...DEFAULT_W4, ...federal }, stateW4: { ...NO_STATE_W4, onFile: true, ...w } });
  it("Oregon: federal tax comes from the federal W-4 when it isn't given", () => {
    const fy = federalYear(2026)!;
    const fit = federalIncomeTax(fy, $(1000), "weekly", DEFAULT_W4);
    expect(or(1000, { status: "single" })?.cents).toBe(or(1000, { status: "single" }, fit)?.cents);
  });
  it("Oregon: transit tax and Paid Leave are taken out even when exempt or without a form", () => {
    const exempt = or(1000, { exempt: true }, $(100));
    expect(exempt?.cents).toBe(0);
    expect(exempt?.deductions).toEqual([{ label: "Oregon statewide transit tax", cents: 100 }, { label: "Paid Leave Oregon", cents: 600 }]);
    expect(or(1000, { onFile: false })?.deductions?.length).toBe(2);
    // Paid Leave stops at $184,500 a year.
    const capped = stateWithholding({ code: "OR", payDate: "2026-12-18", periodStart: "2026-12-01", frequency: "weekly", wagesCents: $(1000), ytdWagesCents: $(184_000), federalW4: DEFAULT_W4, stateW4: { ...NO_STATE_W4, onFile: true, status: "single" } });
    expect(capped?.deductions?.find((d) => d.label === "Paid Leave Oregon")?.cents).toBe(300);
  });
  it("Oregon: no OR-W-4 uses a pre-2020 federal W-4, else 8%; more than 10 allowances means single with none", () => {
    expect(or(1000, { onFile: false }, $(100), { form: "2019", filingStatus: "single", allowances: 1 })?.cents).toBe(or(1000, { status: "single", allowances: 1 }, $(100))?.cents);
    expect(or(1000, { onFile: false }, $(100))?.cents).toBe(8000);
    expect(or(1000, { status: "married", allowances: 11 }, $(100))?.cents).toBe(or(1000, { status: "single" }, $(100))?.cents);
    expect(or(1000, { status: "single", extraCents: $(5) }, $(100))?.cents).toBe((or(1000, { status: "single" }, $(100))?.cents ?? 0) + 500);
    expect(or(0, { status: "single" }, 0)?.cents).toBe(0);
  });
  it("Hawaii: statuses and the lump sum allowance", () => {
    expect(tax("HI", "weekly", 1000, { status: "married_single", allowances: 2 })).toBe(tax("HI", "weekly", 1000, { status: "single", allowances: 2 }));
    // $80 a week is $4,160 a year, under the $4,350 lump sum allowance.
    expect(tax("HI", "weekly", 80, { status: "single", extraCents: $(3) })).toBe(3);
    expect(tax("HI", "weekly", 1000, { status: "disabled" })).toBe(0);
    expect(STATE_FORMS.HI!.exempt).toBe(false);
  });
});

describe("Indiana: state and county (Departmental Notice #1, October 1, 2026)", () => {
  const ind = (w: Partial<StateW4>, periodStart = "2026-12-01") =>
    stateWithholding({ code: "IN", payDate: "2026-12-18", periodStart, frequency: "weekly", wagesCents: $(1000), federalW4: DEFAULT_W4, stateW4: { ...NO_STATE_W4, onFile: true, ...w } });
  it("needs a county, and checks it's on the list", () => {
    expect(ind({ allowances: 1 })?.problem).toMatch(/Indiana county/);
    expect(stateW4Problem("IN", { ...NO_STATE_W4, onFile: false })).toBe("Choose their Indiana county on January 1.");
    expect(stateW4Problem("IN", { ...NO_STATE_W4, onFile: false, locality: "93" })).toMatch(/from the list/);
    expect(stateW4Problem("IN", { ...NO_STATE_W4, onFile: true, locality: "49", allowances3: 100 })).toMatch(/0 to 99/);
    expect(stateW4Problem("IN", { ...NO_STATE_W4, onFile: true, locality: "49", allowances4: 2 })).toBeNull();
    expect(STATE_FORMS.IN!.localities!.length).toBe(93);
  });
  it("Not applicable: state tax only; extra state and county amounts", () => {
    const none = ind({ locality: "none" });
    expect(none?.cents).toBe(2950);
    expect(none?.deductions).toEqual([]);
    const r = ind({ locality: "64", extraCents: $(2), localExtraCents: $(1) });
    expect(r?.cents).toBe(2950 + 200);
    // Porter County 0.5%: $5.00 plus $1 extra (line 10).
    expect(r?.deductions).toEqual([{ label: "Indiana county income tax", cents: 600 }]);
  });
  it("Boone County's October 1 change: earlier periods are refused", () => {
    expect(ind({ locality: "06" }, "2026-09-26")?.problem).toMatch(/Boone County/);
    expect(ind({ locality: "06" }, "2026-10-01")?.deductions?.[0]?.cents).toBe(1710);
    expect(ind({ locality: "49" }, "2026-01-01")?.problem).toBeUndefined();
  });
});
