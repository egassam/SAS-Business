import { describe, expect, it } from "vitest";
import { NEXUS_RULES, can, deferredOn, getTemplate, incomeSchedule, monthlyCents, nexusRuleText, nexusStatus, softwareMonths, tenthsPercent, type SoftwareSubFacts } from "../src/index.js";

describe("software company module", () => {
  it("has its own business type, module and permission for the owner and bookkeeper only", () => {
    const t = getTemplate("software")!;
    expect(t.healthcare).toBe(false);
    expect(t.defaultModules).toContain("software");
    expect(can("owner", "software:read")).toBe(true);
    expect(can("bookkeeper", "software:read")).toBe(true);
    for (const role of ["admin", "manager", "staff", "front_desk"] as const) expect(can(role, "software:read")).toBe(false);
  });

  it("turns prices into a month's recurring income", () => {
    expect(monthlyCents(4900, "month")).toBe(4900);
    expect(monthlyCents(58800, "year")).toBe(4900);
    expect(monthlyCents(9000, "month", 3)).toBe(3000);
    expect(monthlyCents(1000, "week")).toBe(4333);
  });

  it("counts a monthly payment when paid, and spreads a yearly one over 12 months on accrual", () => {
    expect(incomeSchedule({ paidDate: "2026-03-05", periodStart: "2026-03-05", periodEnd: "2026-04-05", amountCents: 4900 }, "accrual")).toEqual([{ d: "2026-03-05", c: 4900 }]);
    const year = incomeSchedule({ paidDate: "2026-01-31", periodStart: "2026-01-31", periodEnd: "2027-01-31", amountCents: 100000 }, "accrual");
    expect(year).toHaveLength(12);
    expect(year[0]).toEqual({ d: "2026-01-31", c: 8333 });
    expect(year[1]!.d).toBe("2026-02-28");
    expect(year.reduce((t, s) => t + s.c, 0)).toBe(100000);
    expect(year[11]!.c).toBe(100000 - 8333 * 11);
    // Paid ahead after three months have been counted.
    expect(deferredOn(year, "2026-01-31", "2026-04-15")).toBe(100000 - 8333 * 3);
    expect(deferredOn(year, "2026-01-31", "2025-12-31")).toBe(0);
    // Cash basis: all of it on the day it's paid.
    expect(incomeSchedule({ paidDate: "2026-01-31", periodStart: "2026-01-31", periodEnd: "2027-01-31", amountCents: 100000 }, "cash")).toEqual([{ d: "2026-01-31", c: 100000 }]);
  });

  it("works out recurring income, subscribers, trials, sign-ups, cancellations and churn by month", () => {
    const subs: SoftwareSubFacts[] = [
      // Paying since January.
      { status: "active", created: "2026-01-10", paidFrom: "2026-01-10", endedOn: null, monthlyCents: 4900, hadTrial: false },
      // Yearly, paying since February.
      { status: "active", created: "2026-02-01", paidFrom: "2026-02-01", endedOn: null, monthlyCents: 5000, hadTrial: false },
      // Trial in March, paying from April, cancelled in May.
      { status: "canceled", created: "2026-03-01", paidFrom: "2026-03-31", endedOn: "2026-05-20", monthlyCents: 5900, hadTrial: true },
      // A trial that ended without paying.
      { status: "canceled", created: "2026-04-02", paidFrom: "2026-05-02", endedOn: "2026-05-02", monthlyCents: 5900, hadTrial: true },
      // Still on a trial today.
      { status: "trialing", created: "2026-06-10", paidFrom: "2026-07-10", endedOn: null, monthlyCents: 4900, hadTrial: true },
    ];
    const [jan, feb, mar, apr, may, jun] = softwareMonths(subs, ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01"], "2026-06-15");
    expect(jan).toMatchObject({ mrrCents: 4900, subscribers: 1, newPaying: 1, cancelled: 0, churnTenths: 0 });
    expect(feb).toMatchObject({ mrrCents: 9900, subscribers: 2, newPaying: 1 });
    expect(mar).toMatchObject({ mrrCents: 15800, subscribers: 3, trialsStarted: 1, newPaying: 1, trialing: 0 });
    expect(apr).toMatchObject({ subscribers: 3, trialing: 1, trialsStarted: 1 });
    expect(may).toMatchObject({ mrrCents: 9900, subscribers: 2, cancelled: 1, churnTenths: 333, trialing: 0, newPaying: 0 });
    expect(jun).toMatchObject({ subscribers: 2, trialing: 1, trialsStarted: 1 });
    expect(tenthsPercent(333)).toBe("33.3%");
  });

  it("warns as a state's sales threshold gets close, counts the home state, and skips states with no sales tax", () => {
    expect(nexusStatus("KS", "KS", 0, 0).level).toBe("home");
    expect(nexusStatus("OR", "KS", 9_000_000, 900).level).toBe("no_tax");
    expect(nexusStatus("TX", "KS", 40_000_000, 10)).toEqual({ level: "near", percent: 80 });
    expect(nexusStatus("TX", "KS", 50_000_000, 10).level).toBe("over");
    // Either sales or the number of sales.
    expect(nexusStatus("GA", "KS", 100, 200).level).toBe("over");
    // New York needs both.
    expect(nexusStatus("NY", "KS", 60_000_000, 50)).toEqual({ level: "under", percent: 50 });
    expect(nexusStatus("NY", "KS", 60_000_000, 100).level).toBe("over");
    expect(nexusRuleText(NEXUS_RULES.GA)).toBe("$100,000 or 200 sales");
    expect(nexusRuleText(NEXUS_RULES.OR)).toBe("No state sales tax");
    expect(Object.keys(NEXUS_RULES)).toHaveLength(51);
  });
});
