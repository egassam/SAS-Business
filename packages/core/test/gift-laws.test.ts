import { describe, expect, it } from "vitest";
import { US_STATES, giftChoiceWarning, giftExpireYears, giftIncomeDate, giftLaw } from "../src/gift-laws.js";

describe("gift certificate expiration by state", () => {
  it("has every state and DC", () => {
    expect(US_STATES).toHaveLength(51);
  });
  it("never expires sooner than the federal 5 years, and never where a state forbids it", () => {
    for (const s of US_STATES) {
      const law = giftLaw(s.code);
      expect(law.years === null || law.years >= 5, s.code).toBe(true);
      expect(law.law.length).toBeGreaterThan(10);
    }
    expect(giftLaw("KS")).toMatchObject({ years: 5 });
    expect(giftLaw("NY").years).toBe(9);
    expect(giftLaw("MA").years).toBe(7);
    expect(giftLaw("ND").years).toBe(6);
    for (const s of ["AZ", "CA", "CT", "FL", "ME", "MN", "MT", "NH", "NJ", "OR", "RI", "VT", "WA", "DC"]) expect(giftLaw(s).years, s).toBeNull();
    expect(giftLaw("TX").years).toBe(5);
  });
  it("doesn't expire before a state is chosen", () => {
    expect(giftLaw(null).years).toBeNull();
    expect(giftLaw("ZZ").years).toBeNull();
  });
  it("counts unused money as income the day it is sold (cash) or when it expires (accrual)", () => {
    expect(giftIncomeDate("2026-12-09", "cash", "2031-12-09")).toBe("2026-12-09");
    expect(giftIncomeDate("2026-12-09", "accrual", "2031-12-09")).toBe("2031-12-09");
    expect(giftIncomeDate("2026-12-09", "accrual", null)).toBeNull();
  });
  it("follows the owner's choice; warns only when it falls short of the state's rule", () => {
    expect(giftExpireYears("KS", null)).toBe(5);
    expect(giftExpireYears("KS", 0)).toBeNull();
    expect(giftExpireYears("CA", 7)).toBe(7);
    expect(giftChoiceWarning("KS", 7)).toBeNull();
    expect(giftChoiceWarning("NY", 5)).toMatch(/at least 9 years/);
    expect(giftChoiceWarning("CA", 5)).toMatch(/never expire/);
    expect(giftChoiceWarning("CA", 0)).toBeNull();
  });
});
