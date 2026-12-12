import { describe, expect, it } from "vitest";
import { busyGrid, classDates, csvCell, describeClassTime, hourLabel, lastMonths, memberBookingProblem, monthEnd, monthLabel, pastCancelCutoff, percentOf, spotsLeft, toCsv, validateClass } from "../src/index.js";

const CLASS = { name: "Spin", description: "", weekdays: [1, 3] as Array<0 | 1 | 2 | 3 | 4 | 5 | 6>, startMinute: 600, durationMinutes: 45, capacity: 10, dropinCents: 1500, startsOn: "2026-12-01", endsOn: null };

describe("classes", () => {
  it("repeats weekly on its days, until its last date", () => {
    // 2026-12-07 is a Monday.
    expect(classDates(CLASS, "2026-12-06", "2026-12-13")).toEqual(["2026-12-07", "2026-12-09"]);
    expect(classDates({ ...CLASS, endsOn: "2026-12-08" }, "2026-12-06", "2026-12-13")).toEqual(["2026-12-07"]);
    expect(classDates(CLASS, "2026-12-10", "2026-12-09")).toEqual([]);
    expect(describeClassTime(CLASS)).toBe("Mon, Wed · 10:00 AM · 45 min");
    expect(validateClass(CLASS)).toBeNull();
    expect(validateClass({ ...CLASS, weekdays: [] })).not.toBeNull();
    expect(spotsLeft(2, 3)).toBe(0);
  });

  it("the cancel cutoff and a member's booking problems", () => {
    const now = { date: "2026-12-07", minute: 480 };
    expect(pastCancelCutoff("2026-12-07", 600, now, 2)).toBe(false);
    expect(pastCancelCutoff("2026-12-07", 600, now, 3)).toBe(true);
    const base = { planClasses: "free" as const, mayEnter: true, classDate: "2026-12-09", startMinute: 600, now, rules: { daysAhead: 14, maxBooked: 0 }, upcomingBooked: 0, visitsLeft: null };
    expect(memberBookingProblem(base)).toBeNull();
    expect(memberBookingProblem({ ...base, planClasses: "none" })).toMatch(/aren't part of this membership/);
    expect(memberBookingProblem({ ...base, mayEnter: false })).toMatch(/can't book classes right now/);
    expect(memberBookingProblem({ ...base, classDate: "2026-12-07", startMinute: 480 })).toMatch(/already started/);
    expect(memberBookingProblem({ ...base, rules: { daysAhead: 1, maxBooked: 0 } })).toBe("Classes can be booked up to 1 day ahead.");
    expect(memberBookingProblem({ ...base, rules: { daysAhead: 14, maxBooked: 2 }, upcomingBooked: 2 })).toMatch(/up to 2 classes booked/);
    expect(memberBookingProblem({ ...base, visitsLeft: 0 })).toMatch(/visits are used/);
  });
});

describe("member report helpers", () => {
  it("months, hours and percents", () => {
    expect(lastMonths("2026-02-15", 3)).toEqual(["2025-12-01", "2026-01-01", "2026-02-01"]);
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
    expect(monthEnd("2026-12-01")).toBe("2026-12-31");
    expect(monthLabel("2026-12-01")).toBe("December 2026");
    expect([hourLabel(0), hourLabel(6), hourLabel(12), hourLabel(18)]).toEqual(["12 AM", "6 AM", "12 PM", "6 PM"]);
    expect(percentOf(1, 3)).toBe(33);
    expect(percentOf(1, 0)).toBe(0);
    const g = busyGrid([{ weekday: 2, hour: 18 }, { weekday: 2, hour: 18 }, { weekday: 9, hour: 1 }]);
    expect(g[2]![18]).toBe(2);
    expect(g.flat().reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("CSV: quoted when needed, and never a spreadsheet formula", () => {
    expect(csvCell('Say "hi", ok')).toBe('"Say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["A", "B"], [[1, "x"]])).toBe("A,B\r\n1,x\r\n");
  });
});
