import { describe, expect, it } from "vitest";
import { DEFAULT_W4, annualTableTax, federalIncomeTax, federalYear, fica, futa, maskSsn, normalizeEin, normalizeSsn, supplementalIncomeTax, w4Problem, type FederalW4 } from "../src/payroll.js";

const fy = federalYear(2026)!;
const w4 = (o: Partial<FederalW4> = {}): FederalW4 => ({ ...DEFAULT_W4, ...o });
const $ = (d: number) => Math.round(d * 100);

// Expected amounts worked by hand from Publication 15-T (2026), Worksheet 1A and the Annual Percentage Method tables.
describe("federal income tax withholding, 2026 (Pub. 15-T Worksheet 1A)", () => {
  it("single, every 2 weeks, $2,000: (52,000 − 8,600) → 1,240 + 12% × 23,500 = 4,060 ÷ 26", () => {
    expect(federalIncomeTax(fy, $(2000), "biweekly", w4())).toBe($(156.15));
  });
  it("married filing jointly, every 2 weeks, $3,000: (78,000 − 12,900) → 2,480 + 12% × 21,000 = 5,000 ÷ 26", () => {
    expect(federalIncomeTax(fy, $(3000), "biweekly", w4({ filingStatus: "married" }))).toBe($(192.31));
  });
  it("head of household, every 2 weeks, $2,000: 43,400 → 1,770 + 12% × 10,150 = 2,988 ÷ 26", () => {
    expect(federalIncomeTax(fy, $(2000), "biweekly", w4({ filingStatus: "head" }))).toBe($(114.92));
  });
  it("Step 2 checked (two jobs), single, weekly $1,000: no adjustment, checkbox table → 2,900 + 22% × 18,750 = 7,025 ÷ 52", () => {
    expect(federalIncomeTax(fy, $(1000), "weekly", w4({ multipleJobs: true }))).toBe($(135.1));
  });
  it("takes off Step 3 credits per period and adds Step 4(c)", () => {
    // 156.1538 − 2,000 ÷ 26 = 79.2308; plus $10 extra.
    expect(federalIncomeTax(fy, $(2000), "biweekly", w4({ dependentsCents: $(2000), extraCents: $(10) }))).toBe($(89.23));
    // Credits never make it negative, but the extra still applies.
    expect(federalIncomeTax(fy, $(500), "biweekly", w4({ dependentsCents: $(4000), extraCents: $(5) }))).toBe($(5));
  });
  it("adds Step 4(a) other income and subtracts Step 4(b) deductions", () => {
    // 52,000 + 2,600 − (5,200 + 8,600) = 40,800 → 1,240 + 12% × 20,900 = 3,748 ÷ 26 = 144.15
    expect(federalIncomeTax(fy, $(2000), "biweekly", w4({ otherIncomeCents: $(2600), deductionsCents: $(5200) }))).toBe($(144.15));
  });
  it("older W-4 (2019 or before): allowances × $4,300", () => {
    // Monthly $5,000, married, 2 allowances: 60,000 − 8,600 = 51,400 → 2,480 + 12% × 7,300 = 3,356 ÷ 12
    expect(federalIncomeTax(fy, $(5000), "monthly", w4({ form: "2019", filingStatus: "married", allowances: 2 }))).toBe($(279.67));
  });
  it("withholds nothing when exempt or under the first bracket", () => {
    expect(federalIncomeTax(fy, $(2000), "biweekly", w4({ exempt: true }))).toBe(0);
    expect(federalIncomeTax(fy, $(300), "weekly", w4())).toBe(0); // 15,600 − 8,600 = 7,000 < 7,500
  });
  it("reads the top bracket", () => {
    expect(annualTableTax(fy.standard.single, 700_000)).toBeCloseTo(192_979.25 + 0.37 * 51_900, 2);
  });
  it("every table is continuous: each row's base equals the tax carried up from the row before (catches copying mistakes)", () => {
    for (const kind of ["standard", "step2"] as const) {
      for (const status of ["single", "married", "head"] as const) {
        const t = fy[kind][status];
        for (let i = 1; i < t.length; i++) {
          const [over, base] = t[i]!;
          const [pOver, pBase, pPct] = t[i - 1]!;
          expect(Math.abs(pBase + ((over - pOver) * pPct) / 100 - base), `${kind} ${status} row ${i}`).toBeLessThan(0.5); // the two-jobs tables halve the standard ones, so a few edges are rounded to whole dollars by the IRS
        }
      }
    }
  });
  it("has no tables for years it doesn't know (never guesses)", () => {
    expect(federalYear(2019)).toBeNull();
  });
  it("supplemental wages: flat 22%", () => {
    expect(supplementalIncomeTax(fy, $(1000))).toBe($(220));
  });
});

describe("social security, Medicare and FUTA, 2026 (Pub. 15)", () => {
  it("6.2% and 1.45% each for employee and employer", () => {
    expect(fica(fy, $(2000), 0)).toEqual({ socialSecurityCents: $(124), medicareCents: $(29), additionalMedicareCents: 0, employerSocialSecurityCents: $(124), employerMedicareCents: $(29), socialSecurityWagesCents: $(2000) });
  });
  it("stops social security at the $184,500 wage base", () => {
    const r = fica(fy, $(1000), $(184_000));
    expect(r.socialSecurityWagesCents).toBe($(500));
    expect(r.socialSecurityCents).toBe($(31));
    expect(r.medicareCents).toBe($(14.5));
    expect(fica(fy, $(1000), $(190_000)).socialSecurityCents).toBe(0);
  });
  it("Additional Medicare Tax: 0.9% (employee only) on wages over $200,000 in the year", () => {
    expect(fica(fy, $(1000), $(199_500)).additionalMedicareCents).toBe($(4.5));
    expect(fica(fy, $(1000), $(250_000)).additionalMedicareCents).toBe($(9));
    expect(fica(fy, $(1000), $(100_000)).additionalMedicareCents).toBe(0);
  });
  it("FUTA: 0.6% after the 5.4% credit, on the first $7,000; more in a credit reduction state", () => {
    expect(futa(fy, $(1000), $(6500))).toEqual({ futaWagesCents: $(500), futaCents: $(3) });
    expect(futa(fy, $(1000), $(6500), 0.003).futaCents).toBe($(4.5));
    expect(futa(fy, $(1000), $(7000)).futaCents).toBe(0);
  });
});

describe("checks", () => {
  it("W-4", () => {
    expect(w4Problem(w4())).toBeNull();
    expect(w4Problem(w4({ form: "2019", filingStatus: "head" }))).toMatch(/head of household/);
    expect(w4Problem(w4({ extraCents: -1 }))).toMatch(/Step 4\(c\)/);
  });
  it("Social Security numbers and EINs", () => {
    expect(normalizeSsn("123-45-6789")).toBe("123456789");
    expect(normalizeSsn("000-12-3456")).toBeNull();
    expect(normalizeSsn("666-12-3456")).toBeNull();
    expect(normalizeSsn("123-00-4567")).toBeNull();
    expect(normalizeSsn("12345")).toBeNull();
    expect(maskSsn("123456789")).toBe("•••-••-6789");
    expect(normalizeEin("12 3456789")).toBe("12-3456789");
    expect(normalizeEin("00-1234567")).toBeNull();
  });
});

import { NO_RATES, NO_WORK, earnings, paycheck, payrollReadyProblem } from "../src/payroll.js";
import { PAYROLL_STATES, payrollState } from "../src/payroll-states.js";
import { stateDateProblem, stateWithholding, NO_STATE_W4 } from "../src/payroll-state-tax.js";

describe("one paycheck", () => {
  it("adds up hourly, overtime at 1.5×, salary per period, per service, commission, tips and bonus", () => {
    const e = earnings({ hourlyCents: $(20), salaryCents: $(26_000), perServiceCents: $(10), commissionBps: 4000 }, { hours: 30.5, overtimeHours: 2, services: 4, serviceSalesCents: $(400), tipsCents: $(55), bonusCents: $(25) }, "biweekly");
    expect(e).toEqual({ regularCents: $(610), overtimeCents: $(60), salaryCents: $(1000), perServiceCents: $(40), commissionCents: $(160), tipsCents: $(55), bonusCents: $(25), grossCents: $(1950) });
  });
  it("withholds federal, social security and Medicare, and adds the employer's share, FUTA and state unemployment", () => {
    const e = earnings({ ...NO_RATES, hourlyCents: $(25) }, { ...NO_WORK, hours: 80 }, "biweekly");
    const p = paycheck({ fy, kind: "employee", frequency: "biweekly", w4: w4(), earnings: e, ytdWagesCents: 0, stateIncomeTaxCents: 0, suiRate: 0.027, suiWageBaseCents: $(9000) });
    expect(p.grossCents).toBe($(2000));
    expect(p.federalIncomeTaxCents).toBe($(156.15));
    expect(p.socialSecurityCents).toBe($(124));
    expect(p.medicareCents).toBe($(29));
    expect(p.netCents).toBe($(2000 - 156.15 - 124 - 29));
    expect(p.employer).toEqual({ socialSecurityCents: $(124), medicareCents: $(29), futaCents: $(12), suiCents: $(54), totalCents: $(219) });
  });
  it("takes other state deductions out of net pay and lists them, leaving out zero amounts", () => {
    const e = earnings({ ...NO_RATES, hourlyCents: $(25) }, { ...NO_WORK, hours: 80 }, "biweekly");
    const d = [{ label: "California SDI", cents: $(26) }, { label: "Nothing", cents: 0 }];
    const p = paycheck({ fy, kind: "employee", frequency: "biweekly", w4: w4(), earnings: e, ytdWagesCents: 0, stateIncomeTaxCents: $(10), stateDeductions: d, suiRate: 0, suiWageBaseCents: 0 });
    expect(p.stateDeductions).toEqual([{ label: "California SDI", cents: $(26) }]);
    expect(p.netCents).toBe($(2000 - 156.15 - 124 - 29 - 10 - 26));
  });
  it("stops state unemployment at the state's wage base", () => {
    const e = earnings({ ...NO_RATES, salaryCents: $(52_000) }, NO_WORK, "biweekly");
    const p = paycheck({ fy, kind: "employee", frequency: "biweekly", w4: w4(), earnings: e, ytdWagesCents: $(8500), stateIncomeTaxCents: 0, suiRate: 0.027, suiWageBaseCents: $(9000) });
    expect(p.suiWagesCents).toBe($(500));
    expect(p.employer.suiCents).toBe($(13.5));
    expect(p.employer.futaCents).toBe(0);
  });
  it("pays contractors in full, with nothing withheld", () => {
    const e = earnings({ ...NO_RATES, perServiceCents: $(45) }, { ...NO_WORK, services: 10 }, "weekly");
    const p = paycheck({ fy, kind: "contractor", frequency: "weekly", w4: w4(), earnings: e, ytdWagesCents: 0, stateIncomeTaxCents: 0, suiRate: 0.027, suiWageBaseCents: $(9000) });
    expect(p.netCents).toBe($(450));
    expect(p.employer.totalCents).toBe(0);
  });
});

describe("states", () => {
  it("lists all 50 states and DC, and which are ready", () => {
    expect(PAYROLL_STATES).toHaveLength(51);
    expect(PAYROLL_STATES.filter((s) => s.status === "ready").map((s) => s.code).sort()).toEqual(["AZ", "CA", "CT", "FL", "GA", "HI", "IA", "ID", "IL", "IN", "KS", "LA", "MA", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE", "NH", "NJ", "NM", "NV", "NY", "OK", "OR", "SC", "SD", "TN", "TX", "UT", "VA", "VT", "WI", "WV", "WY"]);
    const input = (code: string) => ({ code, payDate: "2026-12-18", periodStart: "2026-12-01", frequency: "biweekly" as const, wagesCents: $(1000), federalW4: DEFAULT_W4, stateW4: NO_STATE_W4 });
    expect(stateWithholding(input("TX"))).toEqual({ cents: 0 });
    expect(stateWithholding(input("PA"))).toBeNull();
    expect(payrollState("WA")!.note).toMatch(/family leave/);
  });
  it("won't run payroll without the year's federal tables or for a state that isn't ready", () => {
    const ready = (c: string) => payrollState(c)?.status === "ready";
    expect(payrollReadyProblem("2026-12-18", ["TX", "FL"], ready)).toBeNull();
    expect(payrollReadyProblem("2027-01-08", ["TX"], ready)).toMatch(/2027 federal tax tables/);
    expect(payrollReadyProblem("2026-12-18", ["TX", "PA"], ready)).toMatch(/work in PA/);
    expect(payrollReadyProblem("2026-04-30", ["GA"], ready, stateDateProblem)).toMatch(/May 11, 2026/);
    expect(payrollReadyProblem("2026-05-15", ["GA", "IL"], ready, stateDateProblem)).toBeNull();
  });
});
