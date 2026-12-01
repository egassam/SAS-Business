import { describe, expect, it } from "vitest";
import { describeExpenseRepeat, expenseRepeatDates, mileageCents, parseMiles, parseRateCents } from "../src/accounting.js";

describe("repeating expense dates", () => {
  it("monthly on the 1st, from the start date, within the period", () => {
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2026-01-01", endDate: null }, "2026-03-15", "2026-06-30")).toEqual(["2026-04-01", "2026-05-01", "2026-06-01"]);
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2026-05-10", endDate: null }, "2026-01-01", "2026-06-30")).toEqual(["2026-05-10", "2026-06-10"]);
  });
  it("monthly on the 31st falls on the last day of shorter months, and stays on the 31st after", () => {
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2026-01-31", endDate: null }, "2026-01-01", "2026-05-31")).toEqual([
      "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31",
    ]);
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2028-01-30", endDate: null }, "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });
  it("weekly on the start date's weekday, across years", () => {
    expect(expenseRepeatDates({ frequency: "weekly", startDate: "2026-12-21", endDate: null }, "2026-12-25", "2027-01-12")).toEqual(["2026-12-28", "2027-01-04", "2027-01-11"]);
  });
  it("yearly, with February 29 on February 28 in other years", () => {
    expect(expenseRepeatDates({ frequency: "yearly", startDate: "2028-02-29", endDate: null }, "2028-01-01", "2031-12-31")).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28"]);
    expect(expenseRepeatDates({ frequency: "yearly", startDate: "2025-03-15", endDate: null }, "2026-04-01", "2027-12-31")).toEqual(["2027-03-15"]);
  });
  it("stops at its end date", () => {
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2026-01-05", endDate: "2026-03-04" }, "2026-01-01", "2026-12-31")).toEqual(["2026-01-05", "2026-02-05"]);
    expect(expenseRepeatDates({ frequency: "monthly", startDate: "2026-01-05", endDate: "2025-12-31" }, "2026-01-01", "2026-12-31")).toEqual([]);
  });
  it("describes itself in plain words", () => {
    expect(describeExpenseRepeat({ frequency: "monthly", startDate: "2026-01-01" })).toBe("Every month on the 1st");
    expect(describeExpenseRepeat({ frequency: "monthly", startDate: "2026-01-22" })).toBe("Every month on the 22nd");
    expect(describeExpenseRepeat({ frequency: "monthly", startDate: "2026-01-31" })).toBe("Every month on the 31st (or the last day of shorter months)");
    expect(describeExpenseRepeat({ frequency: "weekly", startDate: "2026-12-21" })).toBe("Every week on Monday");
    expect(describeExpenseRepeat({ frequency: "yearly", startDate: "2026-03-15" })).toBe("Every year on March 15");
  });
});

describe("mileage", () => {
  it("multiplies miles by the rate without losing cents until the end", () => {
    expect(mileageCents(123, 700)).toBe(861); // 12.3 miles at 70 cents
    expect(mileageCents(1, 725)).toBe(7); // 0.1 mile at 72.5 cents = 7.25 cents
    expect(mileageCents(3, 725)).toBe(22); // 21.75 -> 22
  });
  it("reads miles and rates as people type them", () => {
    expect(parseMiles("12.3")).toBe(123);
    expect(parseMiles("8")).toBe(80);
    expect(parseMiles("0")).toBeNull();
    expect(parseMiles("12.34")).toBeNull();
    expect(parseRateCents("70")).toBe(700);
    expect(parseRateCents("72.5")).toBe(725);
    expect(parseRateCents("0.7")).toBe(7);
    expect(parseRateCents("abc")).toBeNull();
  });
});
