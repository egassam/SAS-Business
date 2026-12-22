import { describe, expect, it } from "vitest";
import { hoursLabel, hoursWorked, paidMs, workweekStart, zonedToUtc, type ClockShift } from "../src/index.js";

const TZ = "America/Chicago";
const at = (date: string, h: number, m = 0) => zonedToUtc(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8)), h, m, 0, TZ);
const shift = (date: string, from: number, to: number, breaks: ClockShift["breaks"] = []): ClockShift => ({ start: at(date, from), end: at(date, to), breaks });
const NOW = at("2027-03-31", 12);

describe("time clock hours", () => {
  it("takes out unpaid breaks over 20 minutes; paid and short ones count as work", () => {
    const d = "2027-01-04";
    const br = (min: number, paid: boolean) => [{ start: at(d, 12), end: at(d, 12, min), paid }];
    expect(paidMs(shift(d, 9, 17, br(30, false)), NOW)).toBe(7.5 * 3600_000);
    expect(paidMs(shift(d, 9, 17, br(30, true)), NOW)).toBe(8 * 3600_000);
    expect(paidMs(shift(d, 9, 17, br(20, false)), NOW)).toBe(8 * 3600_000);
    // On a break right now.
    expect(paidMs({ start: at(d, 9), end: null, breaks: [{ start: at(d, 12), end: null, paid: false }] }, at(d, 13))).toBe(3 * 3600_000);
  });

  it("counts overtime over 40 hours a workweek, including days before the pay period", () => {
    // Sunday 2027-01-03 starts the week; Monday to Friday, 9 hours a day.
    const week = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"].map((d) => shift(d, 8, 17));
    expect(workweekStart("2027-01-08")).toBe("2027-01-03");
    expect(hoursWorked(week, "2027-01-03", "2027-01-09", TZ, NOW)).toMatchObject({ regular: 40, overtime: 5 });
    expect(hoursWorked(week, "2027-01-08", "2027-01-15", TZ, NOW)).toMatchObject({ regular: 4, overtime: 5, days: [{ date: "2027-01-08", hours: 9 }] });
    // The next week starts over.
    expect(hoursWorked([...week, shift("2027-01-11", 9, 17)], "2027-01-11", "2027-01-17", TZ, NOW)).toMatchObject({ regular: 8, overtime: 0 });
  });

  it("splits a shift at midnight and gets the hours right when the clocks change", () => {
    const night: ClockShift = { start: at("2027-01-05", 22), end: at("2027-01-06", 2), breaks: [] };
    expect(hoursWorked([night], "2027-01-05", "2027-01-06", TZ, NOW).days).toEqual([{ date: "2027-01-05", hours: 2 }, { date: "2027-01-06", hours: 2 }]);
    // 2027-03-14: 2 am becomes 3 am, so midnight to 8 is 7 hours.
    expect(hoursWorked([shift("2027-03-14", 0, 8)], "2027-03-14", "2027-03-14", TZ, NOW).regular).toBe(7);
  });

  it("says hours in words", () => {
    expect([0, 0.5, 8, 7.75].map(hoursLabel)).toEqual(["0 min", "30 min", "8 h", "7 h 45 min"]);
  });
});
