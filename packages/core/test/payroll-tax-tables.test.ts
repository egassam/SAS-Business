import { describe, expect, it } from "vitest";
import { PAYROLL_STATES } from "../src/payroll-states.js";
import { STATES_WITH_INCOME_TAX_RULES } from "../src/payroll-state-tax.js";
import { TAX_TABLE_SETS, checkTaxTableSet, nextYearMissing, requiredTaxTables, taxApprovalProblem, taxTableName, taxTableSet } from "../src/payroll-tax-tables.js";
import { PAYROLL_YEARS } from "../src/payroll.js";
import { can } from "../src/roles.js";

describe("tax table sets", () => {
  it("every set reproduces every one of its worked examples, to the cent", () => {
    for (const s of TAX_TABLE_SETS) {
      const r = checkTaxTableSet(s);
      expect(r.checks.filter((c) => !c.matches), s.id).toEqual([]);
      expect(r.allMatch).toBe(true);
    }
  });
  it("has one set for each federal year and each state with income tax rules, with a source, link and summary", () => {
    for (const y of PAYROLL_YEARS) expect(taxTableSet(`US-${y}`)).not.toBeNull();
    for (const c of STATES_WITH_INCOME_TAX_RULES) expect(taxTableSet(`${c}-2026`), c).not.toBeNull();
    for (const s of TAX_TABLE_SETS) {
      expect(s.id).toBe(`${s.jurisdiction}-${s.year}`);
      expect(s.url).toMatch(/^https:\/\/[a-z.]*(irs\.gov|azdor\.gov|georgia\.gov|iowa\.gov|illinois\.gov|ncdor\.gov|utah\.gov)\//);
      expect(s.summary.length).toBeGreaterThan(0);
      expect(s.examples.length).toBeGreaterThan(0);
      expect(s.jurisdiction === "US" || PAYROLL_STATES.some((p) => p.code === s.jurisdiction)).toBe(true);
    }
    expect(new Set(TAX_TABLE_SETS.map((s) => s.id)).size).toBe(TAX_TABLE_SETS.length);
  });
  it("a changed number fails its examples (the check catches copying mistakes)", () => {
    const nc = taxTableSet("NC-2026")!;
    const wrong = { ...nc, examples: nc.examples.map((e) => ({ ...e, expectedCents: e.expectedCents + 100 })) };
    expect(checkTaxTableSet(wrong).allMatch).toBe(false);
  });
});

describe("approval", () => {
  it("lists the sets a pay run needs: federal, plus each state with income tax", () => {
    expect(requiredTaxTables("2026-12-18", ["TX", "NC", "IL", "NC"])).toEqual(["US-2026", "IL-2026", "NC-2026"]);
    expect(requiredTaxTables("2026-12-18", [])).toEqual(["US-2026"]);
  });
  it("blocks the run until each set's current revision is approved", () => {
    expect(taxApprovalProblem("2026-12-18", ["NC"], [])).toMatch(/Federal 2026, North Carolina 2026/);
    expect(taxApprovalProblem("2026-12-18", ["NC"], [{ tableId: "US-2026", revision: 1 }])).toMatch(/: North Carolina 2026\./);
    expect(taxApprovalProblem("2026-12-18", ["NC"], [{ tableId: "US-2026", revision: 1 }, { tableId: "NC-2026", revision: 0 }])).toMatch(/North Carolina/);
    expect(taxApprovalProblem("2026-12-18", ["NC", "TX"], [{ tableId: "US-2026", revision: 1 }, { tableId: "NC-2026", revision: 1 }])).toBeNull();
  });
  it("from November 1, says which of next year's tables aren't in yet", () => {
    expect(nextYearMissing("2026-10-31", ["NC"])).toBeNull();
    expect(nextYearMissing("2026-11-01", ["NC", "TX"])).toEqual({ year: 2027, names: ["Federal 2027", "North Carolina 2027"] });
  });
  it("the owner and the accountant (bookkeeper) can approve; nobody else", () => {
    expect(can("owner", "payroll:taxes")).toBe(true);
    expect(can("bookkeeper", "payroll:taxes")).toBe(true);
    expect(can("bookkeeper", "payroll:manage")).toBe(false);
    for (const r of ["admin", "manager", "staff", "front_desk"] as const) expect(can(r, "payroll:taxes")).toBe(false);
    expect(taxTableName({ jurisdiction: "US", year: 2026 })).toBe("Federal 2026");
  });
});
