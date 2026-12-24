import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PRICES, planAccess, planName, planPrice, planPriceText, planStatusFromStripe, planTerm, userTiers } from "../src/subscription.js";

const P = SUBSCRIPTION_PRICES;
const DAY = 86_400_000;
const now = Date.parse("2026-12-09T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("subscription prices", () => {
  it("Solo $49 for 1 person, Team $99 for up to 5, then $20 for each 5 more people and $20 a location (owner, 2026-12-20)", () => {
    expect(P).toMatchObject({ soloCents: 4900, soloUsers: 1, teamCents: 9900, teamUsers: 5, userTierCents: 2000, tierUsers: 5, extraLocationCents: 2000, bankLinkAccounts: 5, bankLinkExtraCents: 200, yearPaidMonths: 10, trialDays: 30, placeholder: false });
    const total = (users: number, locations = 1) => planPrice(users, locations, P).totalCents;
    expect([1, 2, 5, 6, 10, 11, 15, 16].map((u) => total(u))).toEqual([4900, 9900, 9900, 11900, 11900, 13900, 13900, 15900]);
    expect([0, 1, 2, 5, 6, 10, 11, 16].map((u) => userTiers(u, P))).toEqual([0, 0, 0, 0, 1, 1, 2, 3]);
    expect([0, 1, 2].map((u) => planName(u, P))).toEqual(["solo", "solo", "team"]);
    expect(total(0, 0)).toBe(4900);
    expect(total(1, 2)).toBe(6900);
    const p = planPrice(12, 2, P);
    expect(p.plan).toBe("team");
    expect(p.lines.map((l) => [l.kind, l.quantity, l.cents, l.label])).toEqual([
      ["team", 1, 9900, "Team (up to 5 people, 1 location)"],
      ["user_tiers", 2, 4000, "People 6 to 15"],
      ["extra_locations", 1, 2000, "1 more location"],
    ]);
    expect(p.totalCents).toBe(15900);
    expect(p.monthlyCents).toBe(15900);
    expect(planPrice(1, 1, P).lines[0]!.label).toBe("Solo (1 person, 1 location)");
    expect(planPriceText(P)).toBe(
      "Solo: $49.00 a month for 1 person. Team: $99.00 a month for up to 5 people; each 5 more people add $20.00 a month. Each more location is $20.00 a month. Included: forms, notes, accounting, HR, every other tool and the live bank connection for up to 5 accounts ($2.00 a month for each one after). Texting is the one add-on: $25.00 once, then $15.00 a month with 500 texts. Accountants join free. Pay month to month and cancel any time, or pay for the year up front and get 12 months for the price of 10.",
    );
    const withTexts = (term: "monthly" | "yearly") => planPrice(1, 1, P, term, 0, true);
    expect(withTexts("monthly").lines[1]).toEqual({ kind: "texting", label: "Texting (500 texts a month)", quantity: 1, unitCents: 1500, cents: 1500 });
    expect([withTexts("monthly").totalCents, withTexts("yearly").totalCents]).toEqual([6400, 64000]);
  });

  it("the year paid up front is 10 months' price for every part; the old first-year price reads as month to month", () => {
    const y = (users: number, locations = 1) => planPrice(users, locations, P, "yearly");
    expect(y(1).totalCents).toBe(49000);
    expect(y(1).monthlyCents).toBe(4900);
    expect(y(5).totalCents).toBe(99000);
    expect(y(12, 2).lines.map((l) => [l.kind, l.unitCents, l.cents])).toEqual([
      ["team", 99000, 99000],
      ["user_tiers", 20000, 40000],
      ["extra_locations", 20000, 20000],
    ]);
    expect([null, undefined, "monthly", "yearly", "intro"].map((v) => planTerm(v))).toEqual(["monthly", "monthly", "monthly", "yearly", "monthly"]);
  });

  it("is read-only after the trial, after the grace days of a failed card, and after a canceled plan runs out", () => {
    expect(planAccess({ status: "none", trialEndsAt: iso(now + 2.5 * DAY) }, now)).toEqual({ readOnly: false, daysLeft: 3, reason: "trial" });
    expect(planAccess({ status: "none", trialEndsAt: iso(now - 1) }, now)).toEqual({ readOnly: true, daysLeft: null, reason: "trial_over" });
    expect(planAccess({ status: "active", trialEndsAt: iso(now - 99 * DAY) }, now).readOnly).toBe(false);
    expect(planAccess({ status: "comped", trialEndsAt: iso(now - 99 * DAY) }, now).readOnly).toBe(false);
    expect(planAccess({ status: "past_due", trialEndsAt: iso(0), pastDueSince: iso(now - 2 * DAY) }, now)).toEqual({ readOnly: false, daysLeft: 5, reason: "payment_failed" });
    expect(planAccess({ status: "past_due", trialEndsAt: iso(0), pastDueSince: iso(now - 8 * DAY) }, now).readOnly).toBe(true);
    expect(planAccess({ status: "canceled", trialEndsAt: iso(0), periodEnd: iso(now + DAY) }, now)).toEqual({ readOnly: false, daysLeft: 1, reason: "canceled" });
    expect(planAccess({ status: "canceled", trialEndsAt: iso(0), periodEnd: iso(now - DAY) }, now).readOnly).toBe(true);
  });

  it("reads Stripe's statuses", () => {
    expect(["active", "trialing", "past_due", "unpaid", "canceled", "incomplete_expired"].map(planStatusFromStripe)).toEqual(["active", "active", "past_due", "past_due", "canceled", "canceled"]);
  });
});
