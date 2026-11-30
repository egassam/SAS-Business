import { describe, expect, it } from "vitest";
import {
  CONDITIONS,
  EMPTY_HEALTH_HISTORY,
  cautionConditions,
  consentProblems,
  healthHistoryDue,
  healthHistoryProblems,
  signatureProblems,
  type HealthHistory,
} from "../src/intake.js";

const filled: HealthHistory = {
  ...EMPTY_HEALTH_HISTORY,
  dateOfBirth: "1985-04-12",
  emergencyName: "Sam Rivera",
  emergencyPhone: "555-010-0199",
  pressure: "medium",
  hadMassageBefore: true,
};

describe("health history checks", () => {
  it("accepts a complete form", () => {
    expect(healthHistoryProblems(filled, "2026-11-30")).toEqual({});
  });
  it("names each missing answer in plain words", () => {
    const p = healthHistoryProblems(EMPTY_HEALTH_HISTORY, "2026-11-30");
    expect(Object.keys(p).sort()).toEqual(["dateOfBirth", "emergencyName", "emergencyPhone", "hadMassageBefore"]);
    expect(p.dateOfBirth).toBe("Enter your date of birth.");
  });
  it("refuses a birth date in the future and unknown conditions", () => {
    expect(healthHistoryProblems({ ...filled, dateOfBirth: "2027-01-01" }, "2026-11-30").dateOfBirth).toBeTruthy();
    expect(healthHistoryProblems({ ...filled, conditions: ["made_up"] }, "2026-11-30").conditions).toBeTruthy();
  });
  it("asks for details when 'something else' is checked", () => {
    expect(healthHistoryProblems({ ...filled, conditions: ["other"] }, "2026-11-30").conditionDetails).toBeTruthy();
    expect(healthHistoryProblems({ ...filled, conditions: ["other"], conditionDetails: "Tennis elbow" }, "2026-11-30")).toEqual({});
  });
  it("limits long answers", () => {
    expect(healthHistoryProblems({ ...filled, medications: "x".repeat(2001) }, "2026-11-30").medications).toBeTruthy();
  });
});

describe("conditions to check before treatment", () => {
  it("lists only the checked conditions marked for caution, in list order", () => {
    expect(cautionConditions({ conditions: ["arthritis", "pregnant", "blood_clots"] }).map((c) => c.id)).toEqual(["blood_clots", "pregnant"]);
  });
  it("has unique ids", () => {
    expect(new Set(CONDITIONS.map((c) => c.id)).size).toBe(CONDITIONS.length);
  });
});

describe("consent and signature", () => {
  it("requires agreeing", () => {
    expect(consentProblems({ text: "x", agreed: false, privacyNoticeReceived: false }).agreed).toBeTruthy();
    expect(consentProblems({ text: "x", agreed: true, privacyNoticeReceived: false })).toEqual({});
  });
  it("requires a typed name, and a relationship when a guardian signs", () => {
    expect(signatureProblems({ name: " ", signer: "client", relationship: "" }).name).toBeTruthy();
    expect(signatureProblems({ name: "Pat Rivera", signer: "guardian", relationship: "" }).relationship).toBeTruthy();
    expect(signatureProblems({ name: "Pat Rivera", signer: "guardian", relationship: "Parent" })).toEqual({});
  });
});

describe("when a health history should be updated", () => {
  it("is due with none, and 12 months after signing", () => {
    expect(healthHistoryDue(null, "2026-11-30")).toBe(true);
    expect(healthHistoryDue("2026-01-15", "2026-11-30")).toBe(false);
    expect(healthHistoryDue("2025-11-30", "2026-11-29")).toBe(false);
    expect(healthHistoryDue("2025-11-30", "2026-11-30")).toBe(true);
  });
});
