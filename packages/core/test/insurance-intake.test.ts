import { describe, expect, it } from "vitest";
import {
  DEFAULT_INSURANCE_PERMISSION, EMPTY_CLAIM, EMPTY_INSURANCE_INTAKE, EMPTY_INTAKE_POLICY, EMPTY_PERSON, EMPTY_SOAP, claimAnswersFrom, claimFromVisits, cleanInsuranceIntake, companyKey, insuranceIntakeProblems, policyDetailsOf, sameInsurance, startFromLastNote, validateSoap,
  type InsuranceIntake,
} from "../src/index.js";

const person = { ...EMPTY_PERSON, firstName: "Jamie", lastName: "Fakeperson", dob: "1990-02-03", sex: "F" as const, address: "1 Main St", city: "Manhattan", state: "ks", zip: "66502" };
const good: InsuranceIntake = {
  using: true, person, policies: [{ ...EMPTY_INTAKE_POLICY, company: "Fake Health Plan", memberId: "FAKE1" }], accident: { kind: "none", date: "", state: "" }, permission: { text: DEFAULT_INSURANCE_PERMISSION, agreed: true },
};
const today = "2026-12-22";

describe("the insurance part of the intake form (owner, 2026-12-22)", () => {
  it("asks for everything the claim needs, and nothing from someone who pays themselves", () => {
    expect(insuranceIntakeProblems(EMPTY_INSURANCE_INTAKE, today)).toEqual({ using: expect.any(String) });
    expect(insuranceIntakeProblems({ ...EMPTY_INSURANCE_INTAKE, using: false }, today)).toEqual({});
    expect(insuranceIntakeProblems(good, today)).toEqual({});
    expect(Object.keys(insuranceIntakeProblems({ ...EMPTY_INSURANCE_INTAKE, using: true }, today))).toEqual([
      "person.firstName", "person.lastName", "person.dob", "person.sex", "person.address", "person.city", "person.state", "person.zip", "policies.0.company", "policies.0.memberId", "accident.kind", "permission.agreed",
    ]);
    const spouse = { ...good, policies: [{ ...good.policies[0]!, relationship: "spouse" as const }] };
    expect(insuranceIntakeProblems(spouse, today)).toHaveProperty(["policies.0.insured.firstName"]);
    expect(Object.keys(insuranceIntakeProblems({ ...good, accident: { kind: "auto", date: "", state: "" } }, today))).toEqual(["accident.date", "accident.state"]);
    // Auto and workers' comp may have a claim number instead of a member ID.
    expect(insuranceIntakeProblems({ ...good, policies: [{ ...good.policies[0]!, memberId: "", claimNumber: "C1" }] }, today)).toEqual({});
  });

  it("knows when nothing changed, and drops answers that weren't asked", () => {
    const v = cleanInsuranceIntake({ ...good, person: { ...person, city: " Manhattan " }, accident: { kind: "none", date: "2026-01-01", state: "KS" } });
    expect(v.person).toMatchObject({ city: "Manhattan", state: "KS" });
    expect(v.accident).toEqual({ kind: "none", date: "", state: "" });
    const file = { person: v.person, policies: [{ company: "FAKE Health Plan", details: policyDetailsOf(v.policies[0]!) }] };
    expect(sameInsurance(v, file)).toBe(true);
    expect(sameInsurance({ ...v, policies: [{ ...v.policies[0]!, memberId: "FAKE2" }] }, file)).toBe(false);
    expect(sameInsurance(v, { person: null, policies: [] })).toBe(false);
    expect(sameInsurance(cleanInsuranceIntake({ ...good, using: false }), { person: null, policies: [] })).toBe(true);
    expect(companyKey("Blue Cross & Co., Inc.")).toBe(companyKey("blue cross and co inc"));
  });

  it("fills in the claim: accident, signature, and diagnoses and services from the notes", () => {
    expect(claimAnswersFrom({ ...good, accident: { kind: "auto", date: "2026-12-01", state: "KS" } })).toEqual({ work: false, auto: true, autoState: "KS", otherAccident: false, onsetDate: "2026-12-01", signatureOnFile: true });
    const svc = { code: "zz001", modifiers: [], chargeCents: 5000, units: 1 };
    const c = claimFromVisits({ ...EMPTY_CLAIM, diagnoses: ["Z00.0"] }, [
      { date: "2026-12-20", providerId: "p", diagnoses: ["m5450", "M54.2"], services: [svc] },
      { date: "2026-12-21", providerId: "p", diagnoses: ["M54.2"], services: [svc, svc] },
      { date: "2026-12-22", providerId: "p", diagnoses: [], services: [] },
    ]);
    expect(c.diagnoses).toEqual(["M54.50", "M54.2"]);
    expect(c.lines.map((l) => [l.date, l.code, l.pointers])).toEqual([["2026-12-20", "ZZ001", "AB"], ["2026-12-21", "ZZ001", "B"], ["2026-12-21", "ZZ001", "B"], ["2026-12-22", "", "A"]]);
    expect(claimFromVisits({ ...EMPTY_CLAIM, diagnoses: ["Z00.0"] }, [{ date: "2026-12-20", providerId: "p", diagnoses: [], services: [svc] }]).diagnoses).toEqual(["Z00.0"]);
  });

  it("a note keeps what was picked; the diagnoses carry to the next visit, what was done doesn't", () => {
    const billing = { diagnoses: ["M54.50"], services: [{ id: "a", code: "ZZ001", modifiers: [], label: "Fake" }] };
    expect(validateSoap({ ...EMPTY_SOAP, billing })).toBeNull();
    expect(validateSoap({ ...EMPTY_SOAP, billing: { ...billing, diagnoses: ["back pain"] } })).toMatch(/diagnosis/);
    expect(startFromLastNote({ ...EMPTY_SOAP, billing }, EMPTY_SOAP).billing).toEqual({ diagnoses: ["M54.50"], services: [] });
  });
});
