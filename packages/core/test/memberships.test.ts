import { describe, expect, it } from "vitest";
import {
  addMonths,
  cancelsEarly,
  defaultMembershipWaiver,
  describePlan,
  memberStatus,
  minTermEnd,
  newMemberCode,
  normalizeMemberCode,
  periodCents,
  periodStart,
  planTerms,
  validatePlan,
  type PlanInput,
} from "../src/index.js";

const plan: PlanInput = {
  name: "Unlimited", access: "unlimited", visitsPerMonth: null, period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0,
  earlyCancelFeeCents: 0, discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false,
};

describe("memberships", () => {
  it("adds months on the same day, or the last day of a short month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 2)).toBe("2027-01-15");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });

  it("counts billing periods from the start, so the 31st comes back after a short month", () => {
    expect(periodStart("2026-01-31", "month", 1)).toBe("2026-02-28");
    expect(periodStart("2026-01-31", "month", 2)).toBe("2026-03-31");
    expect(periodStart("2026-02-29".replace("2026", "2028"), "year", 1)).toBe("2029-02-28");
  });

  it("prices extra household members, and keeps flat family plans flat", () => {
    expect(periodCents({ priceCents: 4900, family: "addon", addonCents: 2000 }, 3)).toBe(8900);
    expect(periodCents({ priceCents: 9900, family: "flat", addonCents: 0 }, 4)).toBe(9900);
    expect(periodCents({ priceCents: 4900, family: "none", addonCents: 0 }, 1)).toBe(4900);
  });

  it("checks plans, with every extra off by default", () => {
    expect(validatePlan(plan)).toBeNull();
    expect(validatePlan({ ...plan, name: " " })).toMatch(/Name/);
    expect(validatePlan({ ...plan, access: "visits", visitsPerMonth: null })).toMatch(/visits a month/);
    expect(validatePlan({ ...plan, earlyCancelFeeCents: 5000 })).toMatch(/minimum term/);
    expect(validatePlan({ ...plan, family: "addon", maxPeople: 4, addonCents: 0 })).toMatch(/extra person/);
    expect(validatePlan({ ...plan, family: "flat", maxPeople: 1 })).toMatch(/how many people/);
  });

  it("describes a plan and its terms in plain words", () => {
    expect(describePlan(plan)).toBe("Unlimited visits · $49.00 a month");
    expect(describePlan({ ...plan, access: "visits", visitsPerMonth: 8, period: "year", priceCents: 48000 })).toBe("8 visits a month · $480.00 a year");
    const terms = planTerms({ ...plan, signupFeeCents: 2500, minTermMonths: 12, earlyCancelFeeCents: 9900, discountPercent: 10, taxable: true });
    expect(terms[0]).toBe("$49.00 a month, plus sales tax, due on the same date each month.");
    expect(terms.join(" ")).toContain("sign-up fee of $25.00");
    expect(terms.join(" ")).toContain("costs $99.00");
    expect(terms.join(" ")).toContain("10% off");
    expect(planTerms(plan).join(" ")).toContain("No contract");
    expect(planTerms(plan).join(" ")).not.toContain("sign-up fee");
  });

  it("works out the minimum term and early cancelling", () => {
    expect(minTermEnd("2026-12-11", 12)).toBe("2027-12-10");
    expect(minTermEnd("2026-12-11", 0)).toBeNull();
    expect(cancelsEarly("2027-12-10", "2027-12-10")).toBe(true);
    expect(cancelsEarly("2027-12-10", "2027-12-11")).toBe(false);
    expect(cancelsEarly(null, "2027-01-01")).toBe(false);
  });

  it("works out where a membership stands", () => {
    const base = { startDate: "2026-12-01", frozen: false, endsOn: null, oldestUnpaid: null, today: "2026-12-11", graceDays: 7 };
    expect(memberStatus(base)).toBe("active");
    expect(memberStatus({ ...base, oldestUnpaid: "2026-12-11" })).toBe("active"); // due today, not late yet
    expect(memberStatus({ ...base, oldestUnpaid: "2026-12-04" })).toBe("past_due"); // 7 days late
    expect(memberStatus({ ...base, oldestUnpaid: "2026-12-03" })).toBe("stopped"); // 8 days late
    expect(memberStatus({ ...base, frozen: true, oldestUnpaid: "2026-11-01" })).toBe("frozen");
    expect(memberStatus({ ...base, endsOn: "2026-12-10" })).toBe("ended");
    expect(memberStatus({ ...base, endsOn: "2026-12-11" })).toBe("active");
    expect(memberStatus({ ...base, startDate: "2026-12-12" })).toBe("not_started");
  });

  it("makes check-in codes and reads them back however they are typed", () => {
    let i = 0;
    const code = newMemberCode((n) => Uint8Array.from({ length: n }, () => (i++ * 37) % 256));
    expect(code).toMatch(/^MBR-[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(normalizeMemberCode(code.toLowerCase().replace(/-/g, " "))).toBe(code);
    expect(normalizeMemberCode(code.slice(4))).toBe(code);
    expect(normalizeMemberCode("MBR-0000-0000-0000")).toBeNull();
    expect(normalizeMemberCode("hello")).toBeNull();
  });

  it("writes a generic waiver with the business's name", () => {
    const w = defaultMembershipWaiver("Iron Oak Gym");
    expect(w).toContain("Iron Oak Gym");
    expect(w).toContain("RELEASE OF LIABILITY");
    expect(w).toContain("By typing my name below");
    expect(defaultMembershipWaiver("  ")).toContain("the business");
  });
});

import { cardLabel, freezeRequestProblem, nextTryOn } from "../src/index.js";

describe("automatic billing", () => {
  it("retries after 1, 3 and 7 days, never in the past, then stops", () => {
    expect(nextTryOn("2026-12-01", 1, "2026-12-01")).toBe("2026-12-02");
    expect(nextTryOn("2026-12-01", 2, "2026-12-02")).toBe("2026-12-04");
    expect(nextTryOn("2026-12-01", 3, "2026-12-04")).toBe("2026-12-08");
    expect(nextTryOn("2026-12-01", 4, "2026-12-08")).toBeNull();
    expect(nextTryOn("2026-12-01", 1, "2026-12-20")).toBe("2026-12-21");
  });
  it("names the card and checks freeze requests", () => {
    expect(cardLabel("visa", "4242")).toBe("Visa ending 4242");
    expect(cardLabel("weird", "")).toBe("Card");
    expect(freezeRequestProblem("2026-12-11", "2027-01-11", "2026-12-11")).toBeNull();
    expect(freezeRequestProblem("2026-12-10", "2027-01-11", "2026-12-11")).toMatch(/today/);
    expect(freezeRequestProblem("2026-12-12", "2026-12-12", "2026-12-11")).toMatch(/after the start/);
    expect(freezeRequestProblem("2026-12-12", "2028-01-01", "2026-12-11")).toMatch(/up to a year/);
  });
});
