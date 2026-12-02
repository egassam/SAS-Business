import { describe, expect, it } from "vitest";
import { RETENTION, percent, retentionNumbers, retentionStatus, suggestedNextVisit, usualGapDays, type ClientHistory } from "../src/retention.js";

const TODAY = "2026-12-02";
const h = (visits: string[], bookings: ClientHistory["bookings"] = [], extra: Partial<ClientHistory> = {}): ClientHistory => ({ visits, bookings, ...extra });

describe("usual gap", () => {
  it("is the middle gap between visits, so one long break doesn't skew it", () => {
    expect(usualGapDays(["2026-09-01", "2026-09-29", "2026-10-27", "2026-12-01"])).toBe(28);
    expect(usualGapDays(["2026-01-01", "2026-01-15", "2026-07-01"])).toBe(91); // two gaps: the middle of 14 and 167
    expect(usualGapDays(["2026-10-01", "2026-10-01"])).toBeNull(); // the same day twice is one visit
    expect(usualGapDays(["2026-10-01", "2026-10-02"])).toBe(RETENTION.minGapDays);
  });
});

describe("retention status", () => {
  it("is due a week before their usual time and late after it", () => {
    const monthly = ["2026-08-05", "2026-09-02", "2026-09-30", "2026-10-28"]; // every 28 days
    expect(retentionStatus(h(monthly), "2026-11-15")).toMatchObject({ state: "not_due", dueDate: "2026-11-25", daysLate: -10 });
    expect(retentionStatus(h(monthly), "2026-11-20")).toMatchObject({ state: "due", daysLate: -5 });
    expect(retentionStatus(h(monthly), TODAY)).toMatchObject({ state: "late", daysLate: 7, usualGapDays: 28, lastVisit: "2026-10-28" });
  });
  it("a booked visit, a skip, or 'don't suggest' takes them off the list", () => {
    const visits = ["2026-09-02", "2026-10-01"];
    expect(retentionStatus(h(visits, [{ date: "2026-12-10", bookedOn: "2026-11-01" }]), TODAY)).toMatchObject({ state: "booked", nextVisit: "2026-12-10" });
    expect(retentionStatus(h(visits, [], { snoozeUntil: "2026-12-20" }), TODAY).state).toBe("snoozed");
    expect(retentionStatus(h(visits, [], { snoozeUntil: "2026-12-01" }), TODAY).state).toBe("late");
    expect(retentionStatus(h(visits, [], { off: true }), TODAY).state).toBe("off");
  });
  it("today's booking counts as booked until it's checked out", () => {
    expect(retentionStatus(h(["2026-10-01"], [{ date: TODAY, bookedOn: "2026-11-01" }]), TODAY).state).toBe("booked");
    expect(retentionStatus(h(["2026-10-01", TODAY], [{ date: TODAY, bookedOn: "2026-11-01" }]), TODAY).state).toBe("not_due");
  });
  it("one visit: check in after a month; nothing for a year: left to campaigns", () => {
    expect(retentionStatus(h(["2026-11-01"]), TODAY)).toMatchObject({ state: "late", usualGapDays: null, dueDate: "2026-12-01" });
    expect(retentionStatus(h(["2025-11-01"]), TODAY).state).toBe("lapsed");
    expect(retentionStatus(h([]), TODAY).state).toBe("never");
    expect(retentionStatus(h(["2027-01-01"]), TODAY).state).toBe("never"); // future dates aren't visits
  });
});

describe("next visit suggestion", () => {
  it("uses their usual gap in whole weeks, on the same weekday", () => {
    expect(suggestedNextVisit(h(["2026-10-07", "2026-11-04"]), TODAY)).toBe("2026-12-30"); // 28 days
    expect(suggestedNextVisit(h(["2026-11-01", "2026-11-11"]), TODAY)).toBe("2026-12-09"); // 10 days → 1 week
    expect(suggestedNextVisit(h([]), TODAY)).toBe("2026-12-30");
  });
});

describe("retention numbers", () => {
  it("counts rebooking, new clients who came back, and who's due", () => {
    const n = retentionNumbers(
      [
        // Rebooked before leaving on 11-04 (booked that day); not on 11-18.
        h(["2026-11-04", "2026-11-18"], [{ date: "2026-11-18", bookedOn: "2026-11-04" }]),
        // New in September, came back.
        h(["2026-09-10", "2026-10-10"]),
        // New in October, hasn't come back: late.
        h(["2026-10-15"]),
        // New last week: too soon to count as "came back" or not.
        h(["2026-11-25"]),
        // Long gone.
        h(["2025-01-01"]),
      ],
      TODAY,
    );
    expect(n).toEqual({ periodDays: 90, activeClients: 4, visits: 6, rebooked: 1, newClients: 2, cameBack: 1, due: 1, late: 2 });
    expect(percent(n.rebooked, n.visits)).toBe(17);
    expect(percent(0, 0)).toBeNull();
  });
});
