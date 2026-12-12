import { describe, expect, it } from "vitest";
import {
  ownPicksProblem,
  ownRateProblem,
  ownRateText,
  ownStateDateProblem,
  parsePercentPpm,
  stateDetailsProblem,
  stateReadyFor,
  statesNeedingTables,
  withholdingWithOwnRates,
  type OwnTaxRate,
} from "../src/payroll-own-rates.js";
import { DEFAULT_W4 } from "../src/payroll.js";
import { NO_STATE_W4, stateWithholding, type StateW4 } from "../src/payroll-state-tax.js";

const rate = (r: Partial<OwnTaxRate> & Pick<OwnTaxRate, "id" | "state">): OwnTaxRate => ({ kind: "other", label: "City tax", ratePpm: 10_000, wageBaseCents: 0, everyone: true, ...r });
const input = (code: string, wagesCents: number, w: Partial<StateW4> = {}, ytdWagesCents = 0) => ({
  code,
  payDate: "2026-12-18",
  periodStart: "2026-12-01",
  frequency: "biweekly" as const,
  wagesCents,
  ytdWagesCents,
  federalW4: DEFAULT_W4,
  stateW4: { ...NO_STATE_W4, ...w },
});

describe("typed percentages", () => {
  it("reads up to four decimals, with or without a percent sign", () => {
    expect(parsePercentPpm("3.75")).toBe(37_500);
    expect(parsePercentPpm("3.75%")).toBe(37_500);
    expect(parsePercentPpm(".5")).toBe(5_000);
    expect(parsePercentPpm("2.5234")).toBe(25_234);
    expect(parsePercentPpm("0")).toBe(0);
    expect(parsePercentPpm("2.52345")).toBeNull();
    expect(parsePercentPpm("abc")).toBeNull();
    expect(parsePercentPpm("-1")).toBeNull();
    expect(parsePercentPpm("100")).toBeNull();
  });
  it("shows them back", () => {
    expect(ownRateText(37_500)).toBe("3.75%");
    expect(ownRateText(25_234)).toBe("2.5234%");
  });
});

describe("the business's own state income tax rate", () => {
  const pa = rate({ id: "pa", state: "PA", kind: "income", label: "Pennsylvania income tax", ratePpm: 30_700 });
  it("makes payroll possible in a state the app doesn't calculate", () => {
    expect(stateWithholding(input("PA", 200_000))).toBeNull();
    expect(stateReadyFor("PA", [])).toBe(false);
    expect(stateReadyFor("PA", [pa])).toBe(true);
    expect(withholdingWithOwnRates(input("PA", 200_000), [])).toBeNull();
    // 3.07% of $2,000 is $61.40.
    expect(withholdingWithOwnRates(input("PA", 200_000), [pa])).toEqual({ cents: 6_140, deductions: [] });
  });
  it("adds the employee's extra amount, and takes nothing when they're exempt", () => {
    expect(withholdingWithOwnRates(input("PA", 200_000, { ownExtraCents: 1_000 }), [pa])!.cents).toBe(7_140);
    expect(withholdingWithOwnRates(input("PA", 200_000, { ownExtraCents: 1_000, ownExempt: true }), [pa])!.cents).toBe(0);
  });
  it("replaces the app's whole calculation in a state it does calculate", () => {
    const ny = rate({ id: "ny", state: "NY", kind: "income", label: "New York income tax", ratePpm: 50_000 });
    const app = withholdingWithOwnRates(input("NY", 200_000, { onFile: true, status: "single", locality: "nyc" }), []);
    expect(app!.deductions!.length).toBeGreaterThan(0);
    expect(withholdingWithOwnRates(input("NY", 200_000, { onFile: true, status: "single", locality: "nyc" }), [ny])).toEqual({ cents: 10_000, deductions: [] });
  });
  it("needs no tax tables and no dates", () => {
    expect(statesNeedingTables(["KS", "IL", "PA"], [rate({ id: "ks", state: "KS", kind: "income" })])).toEqual(["IL", "PA"]);
    expect(ownStateDateProblem("ID", "2026-07-01", [])).toMatch(/Idaho/);
    expect(ownStateDateProblem("ID", "2026-07-01", [rate({ id: "id", state: "ID", kind: "income" })])).toBeNull();
  });
  it("skips the state form's checks, since the form isn't used", () => {
    expect(stateDetailsProblem("IN", { ...NO_STATE_W4 }, [])).toMatch(/county/);
    expect(stateDetailsProblem("IN", { ...NO_STATE_W4 }, [rate({ id: "in", state: "IN", kind: "income" })])).toBeNull();
  });
});

describe("other rates in a state", () => {
  const phl = rate({ id: "phl", state: "PA", label: "Philadelphia wage tax", ratePpm: 37_400, everyone: false });
  const pfl = rate({ id: "pfl", state: "KS", label: "Paid leave", ratePpm: 5_000, wageBaseCents: 1_000_000 });
  it("are added on top of the app's own calculation", () => {
    const app = withholdingWithOwnRates(input("KS", 200_000, { onFile: true, status: "single" }), [])!;
    const both = withholdingWithOwnRates(input("KS", 200_000, { onFile: true, status: "single" }), [pfl])!;
    expect(both.cents).toBe(app.cents);
    expect(both.deductions).toEqual([{ label: "Paid leave", cents: 1_000 }]);
  });
  it("stop at the yearly wage limit", () => {
    // $9,000 earned before, $10,000 limit: only $1,000 of this $2,000 paycheck is taxed.
    expect(withholdingWithOwnRates(input("KS", 200_000, {}, 900_000), [pfl])!.deductions).toEqual([{ label: "Paid leave", cents: 500 }]);
    expect(withholdingWithOwnRates(input("KS", 200_000, {}, 1_000_000), [pfl])!.deductions).toEqual([{ label: "Paid leave", cents: 0 }]);
  });
  it("apply only to people picked when not for everyone", () => {
    const pa = rate({ id: "pa", state: "PA", kind: "income", ratePpm: 30_700 });
    expect(withholdingWithOwnRates(input("PA", 200_000), [pa, phl])!.deductions).toEqual([]);
    expect(withholdingWithOwnRates(input("PA", 200_000, { ownTaxes: ["phl"] }), [pa, phl])!.deductions).toEqual([{ label: "Philadelphia wage tax", cents: 7_480 }]);
  });
  it("don't make a state ready on their own", () => {
    expect(withholdingWithOwnRates(input("PA", 200_000, { ownTaxes: ["phl"] }), [phl])).toBeNull();
  });
  it("only count picks from the person's own state", () => {
    expect(ownPicksProblem("PA", { ...NO_STATE_W4, ownTaxes: ["phl"] }, [phl])).toBeNull();
    expect(ownPicksProblem("KS", { ...NO_STATE_W4, ownTaxes: ["phl"] }, [phl])).toMatch(/isn't one of your rates/);
    expect(ownPicksProblem("KS", { ...NO_STATE_W4, ownTaxes: ["pfl"] }, [pfl])).toMatch(/isn't one of your rates/);
  });
});

describe("checking a rate before it's saved", () => {
  const base = { state: "PA", kind: "other" as const, label: "Philadelphia wage tax", ratePpm: 37_400, wageBaseCents: 0, everyone: false };
  it("accepts a good rate", () => expect(ownRateProblem(base, [])).toBeNull());
  it("refuses a second income rate for a state, a duplicate name, no name, and a rate over 20%", () => {
    const income = rate({ id: "a", state: "PA", kind: "income" });
    expect(ownRateProblem({ ...base, kind: "income" }, [income])).toMatch(/already an income tax rate/);
    expect(ownRateProblem(base, [rate({ id: "b", state: "PA", label: "philadelphia WAGE tax" })])).toMatch(/already a rate called/);
    expect(ownRateProblem({ ...base, label: " " }, [])).toMatch(/what it's called/);
    expect(ownRateProblem({ ...base, ratePpm: 200_001 }, [])).toMatch(/0 to 20/);
    expect(ownRateProblem({ ...base, state: "ZZ" }, [])).toMatch(/state/);
  });
});
