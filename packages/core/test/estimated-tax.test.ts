import { describe, expect, it } from "vitest";
import {
  FEDERAL_2026,
  FEDERAL_2027,
  estDueDates,
  estimateOwner,
  federalTableFor,
  incomeTax,
  nextWeekday,
  projectYear,
  quarterDueSoon,
  quarterPlan,
  safeHarborYear,
  selfEmploymentTax,
  type EstFilingStatus,
} from "../src/index.js";

const T = FEDERAL_2026;
const none = { otherIncome: 0, otherDeductions: 0 };

describe("estimated tax (worked by hand)", () => {
  it("self-employment tax on $80,000", () => {
    // 92.35% = $73,880; 12.4% = $9,161.12; 2.9% = $2,142.52.
    expect(selfEmploymentTax(T, "single", 8_000_000)).toEqual({ tax: 1_130_364, deductible: 565_182 });
  });

  it("stops Social Security at the wage base and adds the 0.9% above $200,000", () => {
    // $277,050 net: SS on $184,500 = $22,878; Medicare $8,034.45; additional $693.45.
    expect(selfEmploymentTax(T, "single", 30_000_000).tax).toBe(2_287_800 + 803_445 + 69_345);
    expect(selfEmploymentTax(T, "single", 40_000).tax).toBe(0);
    expect(selfEmploymentTax(T, "single", -5_000).tax).toBe(0);
  });

  it("brackets", () => {
    expect(incomeTax(T, "single", 0)).toBe(0);
    expect(incomeTax(T, "single", 1_240_000)).toBe(124_000);
    expect(incomeTax(T, "married_joint", 10_080_000)).toBe(248_000 + 912_000);
  });

  it("a sole owner with $80,000 profit", () => {
    const e = estimateOwner(T, 8_000_000, { status: "single", ...none }, true);
    // Taxable $58,248.18: $1,240 + $4,560 + 22% of $7,848.18.
    expect(e.taxable).toBe(5_824_818);
    expect(e.incomeTax).toBe(752_660);
    expect(e.total).toBe(1_130_364 + 752_660);
  });

  it("S-corp owners pay no self-employment tax on their share; other income only adds the extra tax", () => {
    const s = estimateOwner(T, 8_000_000, { status: "single", ...none }, false);
    expect(s.seTax).toBe(0);
    expect(s.incomeTax).toBe(incomeTax(T, "single", 8_000_000 - 1_610_000));
    const withJob = estimateOwner(T, 1_000_000, { status: "single", otherIncome: 5_000_000, otherDeductions: 0 }, false);
    expect(withJob.incomeTax).toBe(incomeTax(T, "single", 6_000_000 - 1_610_000) - incomeTax(T, "single", 5_000_000 - 1_610_000));
  });

  it("projects the year by days", () => {
    expect(projectYear(4_000_000, 2026, "2026-06-30")).toEqual({ projected: 8_066_298, days: 181, daysInYear: 365 });
    expect(projectYear(4_000_000, 2026, "2027-02-01").projected).toBe(4_000_000);
    expect(projectYear(4_000_000, 2027, "2026-12-16").projected).toBe(0);
  });

  it("safe harbor: 110% over $150,000", () => {
    expect(safeHarborYear(2_000_000, 16_000_000, "single")).toBe(2_200_000);
    expect(safeHarborYear(2_000_000, 15_000_000, "single")).toBe(2_000_000);
    expect(safeHarborYear(2_000_000, 8_000_000, "married_separate")).toBe(2_200_000);
    expect(safeHarborYear(2_000_000, 99_000_000, "single", true)).toBe(2_000_000);
  });

  it("due dates move off weekends; C-corps pay in December", () => {
    expect(estDueDates(2026)).toEqual(["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"]);
    expect(estDueDates(2026, true)[3]).toBe("2026-12-15");
    expect(estDueDates(2028)[0]).toBe("2028-04-17");
    expect(nextWeekday("2026-11-14")).toBe("2026-11-16");
  });

  it("quarters catch up and count overpayments", () => {
    const dues = estDueDates(2026);
    expect(quarterPlan(1_000_000, dues, [0, 0, 0, 0]).map((q) => q.suggested)).toEqual([250_000, 500_000, 750_000, 1_000_000]);
    expect(quarterPlan(1_000_000, dues, [300_000, 200_000, 0, 0]).map((q) => q.suggested)).toEqual([250_000, 200_000, 250_000, 500_000]);
    expect(quarterPlan(-5, dues, []).every((q) => q.suggested === 0)).toBe(true);
  });

  it("reminder window and table years", () => {
    const dues = estDueDates(2026);
    expect(quarterDueSoon(dues, "2027-01-08")).toBe(4);
    expect(quarterDueSoon(dues, "2027-01-07")).toBe(null);
    expect(quarterDueSoon(dues, "2027-01-16")).toBe(null);
    expect(federalTableFor(2026).exact).toBe(true);
    expect(federalTableFor(2027)).toEqual({ table: FEDERAL_2027, exact: true });
    expect(federalTableFor(2028)).toEqual({ table: FEDERAL_2027, exact: false });
  });

  it("2027 brackets match Revenue Procedure 2026-35's printed tax at the start of each bracket", () => {
    // "Over $X: $Y plus N% of the excess over $X": the tax at each edge is the printed $Y.
    const printed: Record<string, Array<[number, number]>> = {
      married_joint: [[25600, 2560], [104050, 11974], [218250, 37098], [416650, 84714], [529100, 120698], [793650, 213290.5]],
      head_of_household: [[18250, 1825], [69650, 7993], [109100, 16672], [208300, 40480], [264550, 58480], [661350, 197360]],
      single: [[12800, 1280], [52025, 5987], [109125, 18549], [208325, 42357], [264550, 60349], [661375, 199237.75]],
      married_separate: [[12800, 1280], [52025, 5987], [109125, 18549], [208325, 42357], [264550, 60349], [396825, 106645.25]],
    };
    for (const [status, rows] of Object.entries(printed)) {
      for (const [edge, tax] of rows) expect(incomeTax(FEDERAL_2027, status as EstFilingStatus, edge * 100), `${status} ${edge}`).toBe(Math.round(tax * 100));
    }
    expect(FEDERAL_2027.standardDeduction).toEqual({ single: 1_660_000, married_joint: 3_320_000, married_separate: 1_660_000, head_of_household: 2_492_500 });
    expect(FEDERAL_2027.wageBase).toBe(19_230_000);
  });
});
