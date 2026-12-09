import { describe, expect, it } from "vitest";
import { US_STATES, giftIncomeDate, giftLaw } from "../src/gift-laws.js";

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
});
