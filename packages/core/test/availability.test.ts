import { describe, expect, it } from "vitest";
import { outsideHours, validateHours, weekdaysOf, type HoursRange } from "../src/availability.js";
import type { Schedule } from "../src/recurrence.js";

const TUE = "2026-12-01";
const nineToFive = (days: number[]): HoursRange[] => days.map((d) => ({ weekday: d as 0, startMinute: 540, endMinute: 1020 }));
const s = (over: Partial<Schedule>): Schedule => ({ startDate: TUE, startMinute: 600, durationMinutes: 60, recurrence: null, ...over });

describe("working hours", () => {
  it("no hours set means any time is fine", () => {
    expect(outsideHours(s({ startMinute: 1380 }), [])).toBeNull();
  });
  it("one-time visits must fit their day's hours", () => {
    expect(outsideHours(s({}), nineToFive([2]))).toBeNull();
    expect(outsideHours(s({ startMinute: 990 }), nineToFive([2]))).toBe(2); // 4:30-5:30 runs past 5
    expect(outsideHours(s({}), nineToFive([1, 3]))).toBe(2); // not working Tuesdays
  });
  it("weekly series are checked on each of their days", () => {
    const series = s({ recurrence: { freq: "weekly", interval: 2, weekdays: [2, 4], end: { type: "never" } } });
    expect(outsideHours(series, nineToFive([2, 4]))).toBeNull();
    expect(outsideHours(series, nineToFive([2]))).toBe(4);
  });
  it("a never-ending monthly-by-date series lands on every weekday over time", () => {
    const series = s({ recurrence: { freq: "monthly", interval: 1, monthlyBy: "dayOfMonth", end: { type: "never" } } });
    expect(weekdaysOf(series)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(outsideHours(series, nineToFive([1, 2, 3, 4, 5]))).toBe(0);
  });
  it("monthly by weekday stays on its weekday", () => {
    const series = s({ startDate: "2026-12-08", recurrence: { freq: "monthly", interval: 1, monthlyBy: "weekdayOfMonth", end: { type: "never" } } });
    expect(weekdaysOf(series)).toEqual([2]);
  });
  it("a short series with an end only needs its real days", () => {
    const series = s({ recurrence: { freq: "monthly", interval: 1, monthlyBy: "dayOfMonth", end: { type: "count", count: 2 } } });
    expect(weekdaysOf(series)).toEqual([2, 5]); // Dec 1 2026 (Tue), Jan 1 2027 (Fri)
  });
  it("split shifts work", () => {
    const split: HoursRange[] = [
      { weekday: 2, startMinute: 540, endMinute: 720 },
      { weekday: 2, startMinute: 780, endMinute: 1020 },
    ];
    expect(outsideHours(s({ startMinute: 660 }), split)).toBeNull();
    expect(outsideHours(s({ startMinute: 690 }), split)).toBe(2); // 11:30-12:30 crosses lunch
  });
  it("validates hours", () => {
    expect(validateHours(nineToFive([1, 2]))).toBeNull();
    expect(validateHours([{ weekday: 1, startMinute: 600, endMinute: 540 }])).toMatch(/before/);
    expect(validateHours([{ weekday: 1, startMinute: 540, endMinute: 720 }, { weekday: 1, startMinute: 700, endMinute: 800 }])).toMatch(/overlap/);
  });
  it("a day with a break: a visit must fit in one working period", () => {
    const hours: HoursRange[] = [
      { weekday: 2, startMinute: 555, endMinute: 690 },
      { weekday: 2, startMinute: 840, endMinute: 1080 },
    ];
    const at = (startMinute: number): Schedule => ({ startDate: "2026-12-01", startMinute, durationMinutes: 60, recurrence: null, skipDates: [] });
    expect(outsideHours(at(570), hours)).toBeNull(); // 9:30
    expect(outsideHours(at(660), hours)).toBe(2); // 11:00 runs into the break
    expect(outsideHours(at(780), hours)).toBe(2); // 1:00 starts in the break
    expect(outsideHours(at(900), hours)).toBeNull(); // 3:00
    expect(validateHours(hours)).toBeNull();
    expect(validateHours([...hours, { weekday: 2, startMinute: 600, endMinute: 900 }])).toMatch(/cannot overlap/);
  });
});
