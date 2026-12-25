import { describe, expect, it } from "vitest";
import { NEW_HIRE_REGISTRIES, PAYROLL_STATE_CODES, newHireRegistry } from "../src/index.js";
import { expiryState, federalHolidays, fillHrDoc, hrDocTemplates, hrPayText, hrToDo, i9Section2Due, newHireReportDue, routingNumberOk, w9Problems, EMPTY_W9, i9Section1Problems, EMPTY_I9_SECTION1 } from "../src/hr.js";

describe("HR", () => {
  it("checks routing numbers with the ABA check digit", () => {
    expect(routingNumberOk("123456780")).toBe(true);
    expect(routingNumberOk("123456789")).toBe(false);
    expect(routingNumberOk("000000000")).toBe(false);
    expect(routingNumberOk("12345")).toBe(false);
  });

  it("lists federal holidays as observed (Saturday to Friday, Sunday to Monday)", () => {
    expect(federalHolidays(2027)).toEqual([
      "2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05",
      "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24", "2027-12-31",
    ]);
  });

  it("works out the I-9 and new-hire report due dates", () => {
    // Monday 2027-01-04: 3 business days later is Thursday.
    expect(i9Section2Due("2027-01-04")).toBe("2027-01-07");
    // Thursday: skips the weekend.
    expect(i9Section2Due("2027-01-07")).toBe("2027-01-12");
    // Federal holidays don't count: Martin Luther King Jr. Day, Thanksgiving, Christmas observed on Friday the 24th.
    expect(i9Section2Due("2027-01-15")).toBe("2027-01-21");
    expect(i9Section2Due("2027-11-24")).toBe("2027-11-30");
    expect(i9Section2Due("2027-12-23")).toBe("2027-12-29");
    expect(newHireReportDue("2027-01-04")).toBe("2027-01-24");
  });

  it("fills in each person's details and describes pay in words", () => {
    const pay = hrPayText({ hourlyCents: 2500, salaryCents: 0, perServiceCents: 0, commissionBps: 4000 });
    expect(pay).toBe("$25.00 an hour and 40% commission on the services they provide");
    expect(hrPayText({ hourlyCents: 0, salaryCents: 0, perServiceCents: 0, commissionBps: 0 })).toBe("as agreed");
    expect(fillHrDoc("Hi {{name}}, {{ jobTitle }} at {{business}}. {{other}}", { name: "Jo", business: "Fake Spa", jobTitle: "", startDate: "", pay, state: "Kansas" })).toBe("Hi Jo, — at Fake Spa. {{other}}");
    expect(hrDocTemplates("Fake Spa").map((t) => t.appliesTo)).toEqual(["employee", "contractor", "contractor", "employee", "contractor", "employee"]);
    const forContractor = hrDocTemplates("Fake Spa").find((t) => t.kind === "confidentiality_contractor")!.body;
    expect(forContractor).toMatch(/Contractor will/);
    expect(forContractor).not.toMatch(/\b(I|me|my|workforce|dismissal)\b/);
  });

  it("checks the W-9 and I-9 answers", () => {
    expect(Object.keys(w9Problems(EMPTY_W9))).toEqual(["name", "taxClass"]);
    expect(w9Problems({ ...EMPTY_W9, name: "Pat", taxClass: "s_corp", taxIdKind: "ssn" }).taxIdKind).toMatch(/EIN/);
    expect(i9Section1Problems({ ...EMPTY_I9_SECTION1, status: "permanent_resident" }, "2027-01-01").uscisNumber).toBeTruthy();
    expect(i9Section1Problems({ ...EMPTY_I9_SECTION1, status: "citizen" }, "2027-01-01")).toEqual({});
  });

  it("says what's left and what's expiring", () => {
    expect(hrToDo({ kind: "employee", status: "submitted", i9Done: false, reportedOn: null, inPayroll: false })).toHaveLength(3);
    expect(hrToDo({ kind: "contractor", status: "submitted", i9Done: false, reportedOn: null, inPayroll: false })).toEqual(["Add them to payroll."]);
    expect(expiryState("2027-01-10", "2027-01-01")).toBe("soon");
    expect(expiryState("2026-12-31", "2027-01-01")).toBe("expired");
    expect(expiryState("2027-06-01", "2027-01-01")).toBeNull();
  });
});

describe("state new-hire registries", () => {
  it("every payroll state has a website and a deadline of 20 days or fewer", () => {
    for (const code of PAYROLL_STATE_CODES) {
      const r = newHireRegistry(code);
      expect(r, code).not.toBeNull();
      expect(r!.url, code).toMatch(/^https?:\/\/[^\s]+$/);
      expect(r!.days, code).toBeGreaterThan(0);
      expect(r!.days, code).toBeLessThanOrEqual(20);
    }
    expect(Object.keys(NEW_HIRE_REGISTRIES).sort()).toEqual([...PAYROLL_STATE_CODES].sort());
  });

  it("uses the state's own deadline when it's sooner than 20 days", () => {
    expect(newHireRegistry("KS")!.url).toBe("https://www.dol.ks.gov/employers/employer-services/new-hire-reporting");
    expect(newHireReportDue("2027-01-04", "KS")).toBe("2027-01-24");
    expect(newHireReportDue("2027-01-04", "AL")).toBe("2027-01-11");
    expect(newHireReportDue("2027-01-04", "GA")).toBe("2027-01-14");
    expect(newHireReportDue("2027-01-04", "XX")).toBe("2027-01-24");
  });
});
