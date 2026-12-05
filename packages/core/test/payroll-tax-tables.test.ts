import { describe, expect, it } from "vitest";
import { PAYROLL_STATES } from "../src/payroll-states.js";
import { STATES_WITH_INCOME_TAX_RULES } from "../src/payroll-state-tax.js";
import { TAX_TABLE_SETS, appLatest, newerTaxTables, carryForwardOptions, checkTaxTableSet, needsCloserLook, nextYearMissing, numbersYearFor, requiredTaxTables, taxApprovalProblem, taxTableName, taxTableSet } from "../src/payroll-tax-tables.js";
import { stateWithholding, NO_STATE_W4 } from "../src/payroll-state-tax.js";
import { DEFAULT_W4 } from "../src/payroll.js";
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
  it("each example in a set has its own label (the Tax tables screen keys rows by it)", () => {
    for (const s of TAX_TABLE_SETS) expect(new Set(s.examples.map((e) => e.label)).size, s.id).toBe(s.examples.length);
  });
  it("has one set for each federal year and each state with income tax rules, with a source, link and summary", () => {
    for (const y of PAYROLL_YEARS) expect(taxTableSet(`US-${y}`)).not.toBeNull();
    for (const c of STATES_WITH_INCOME_TAX_RULES) expect(taxTableSet(`${c}-2026`), c).not.toBeNull();
    for (const s of TAX_TABLE_SETS) {
      expect(s.id).toBe(`${s.jurisdiction}-${s.year}`);
      expect(s.url).toMatch(/^https:\/\/[a-z.]*(irs\.gov|azdor\.gov|georgia\.gov|iowa\.gov|illinois\.gov|ncdor\.gov|utah\.gov|ca\.gov|ny\.gov|nj\.gov|virginia\.gov|michigan\.gov|mass\.gov|idaho\.gov|ms\.gov|oklahoma\.gov|sc\.gov|ksrevenue\.gov|nd\.gov|wi\.gov|newmexico\.gov|state\.mn\.us|vermont\.gov|ct\.gov|wv\.gov|mo\.gov|la\.gov|nebraska\.gov|mt\.gov|hawaii\.gov|oregon\.gov|in\.gov)\//);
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
    // A state's next-year set is needed even before it's in the app.
    expect(requiredTaxTables("2027-01-08", ["IL", "TX"])).toEqual(["IL-2027"]);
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

describe("tables that don't change", () => {
  const approved = [{ tableId: "US-2026", revision: 1 }, { tableId: "IL-2026", revision: 1 }];
  it("a built-in carried set (the state's notice says no change) reruns the earlier year's examples", () => {
    const il = taxTableSet("IL-2026")!;
    const carried = { ...il, id: "IL-2027", year: 2027, carriedFrom: "IL-2026", examples: il.examples.map((e) => ({ ...e })) };
    expect(checkTaxTableSet(carried).allMatch).toBe(true);
  });
  it("from December 1, offers to keep last year's tables for a state with none for next year, once last year's are approved", () => {
    expect(carryForwardOptions("2026-11-30", ["IL"], approved)).toEqual([]);
    expect(carryForwardOptions("2026-12-01", ["IL", "TX"], [])).toEqual([{ id: "IL-2027", name: "Illinois 2027", fromId: "IL-2026", fromName: "Illinois 2026", fromApproved: false, kept: false }]);
    expect(carryForwardOptions("2026-12-01", ["IL"], approved)[0]!.fromApproved).toBe(true);
  });
  it("a kept state uses last year's numbers, and counts as approved; until then the run says what to do", () => {
    expect(numbersYearFor("IL", 2027, approved)).toBeNull();
    expect(taxApprovalProblem("2027-01-08", ["IL"], approved)).toMatch(/Illinois 2027 \(not in the app yet: update the app, or keep using 2026's\)/);
    const kept = [...approved, { tableId: "IL-2027", revision: 0, carriedFrom: "IL-2026" }];
    expect(numbersYearFor("IL", 2027, kept)).toBe(2026);
    expect(numbersYearFor("IL", 2026, kept)).toBe(2026);
    expect(carryForwardOptions("2027-01-02", ["IL"], kept)[0]!.kept).toBe(true);
    const r = stateWithholding({ code: "IL", payDate: "2027-01-08", periodStart: "2026-12-28", frequency: "weekly", wagesCents: 80000, numbersYear: 2026, federalW4: DEFAULT_W4, stateW4: { ...NO_STATE_W4, onFile: true, allowances: 2, allowances2: 2 } });
    expect(r).toEqual({ cents: 3213 });
    expect(stateWithholding({ code: "IL", payDate: "2027-01-08", periodStart: "2026-12-28", frequency: "weekly", wagesCents: 80000, federalW4: DEFAULT_W4, stateW4: NO_STATE_W4 })!.problem).toMatch(/keep using 2026's on the Tax tables screen/);
  });
  it("flags sets whose examples are all worked by hand", () => {
    expect(needsCloserLook(taxTableSet("US-2026")!)).toBe(true);
    expect(needsCloserLook(taxTableSet("AZ-2026")!)).toBe(true);
    expect(needsCloserLook(taxTableSet("NC-2026")!)).toBe(false);
  });
});

describe("update ready (computer installs)", () => {
  it("the website's app-latest.json lists exactly the tax tables in this version", async () => {
    const { readFileSync } = await import("node:fs");
    const file = JSON.parse(readFileSync(new URL("../../../apps/site/public/app-latest.json", import.meta.url), "utf8"));
    expect(file).toEqual(appLatest());
  });
  it("names versions the website has that this copy doesn't", () => {
    expect(newerTaxTables(appLatest())).toEqual([]);
    expect(newerTaxTables({ taxTables: { ...appLatest().taxTables, "US-2027": 1, "NC-2026": 2 } })).toEqual(["Federal 2027", "North Carolina 2026"]);
    expect(newerTaxTables({ taxTables: { "NC-2026": 1, "bad id": 9, "XX-2027": "1" } })).toEqual([]);
    expect(newerTaxTables(null)).toEqual([]);
    expect(newerTaxTables("<html>")).toEqual([]);
  });
});
