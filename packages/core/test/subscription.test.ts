import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PRICES, introEndsAt, planAccess, planPrice, planPriceText, planStatusFromStripe, userTiers } from "../src/subscription.js";

const P = SUBSCRIPTION_PRICES;
const DAY = 86_400_000;
const now = Date.parse("2026-12-09T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("subscription prices", () => {
  it("uses the owner's prices: $59 for up to 4 users, then $20 user tiers (5-10, then each 5 more) and $20 a location", () => {
    expect(P).toMatchObject({ baseCents: 5900, introBaseCents: 4900, introMonths: 12, baseUsers: 4, userTierCents: 2000, firstTierMaxUsers: 10, tierUsers: 5, extraLocationCents: 2000, trialDays: 30, placeholder: false });
    const total = (users: number, locations = 1) => planPrice(users, locations, P).totalCents;
    expect([1, 4, 5, 10, 11, 15, 16, 20, 21].map((u) => total(u))).toEqual([5900, 5900, 7900, 7900, 9900, 9900, 11900, 11900, 13900]);
    expect([0, 4, 5, 10, 11, 15, 16, 25, 26].map((u) => userTiers(u, P))).toEqual([0, 0, 1, 1, 2, 2, 3, 4, 5]);
    expect(total(0, 0)).toBe(5900);
    const p = planPrice(12, 2, P);
    expect(p.lines.map((l) => [l.kind, l.quantity, l.cents, l.label])).toEqual([
      ["base", 1, 5900, "No SAS Business (up to 4 users, 1 location)"],
      ["user_tiers", 2, 4000, "Users 11 to 15"],
      ["extra_locations", 1, 2000, "1 more location"],
    ]);
    expect(p.totalCents).toBe(11900);
    expect(planPriceText(P)).toBe(
      "$49.00 a month for the first year with a 1-year commitment, then $59.00 a month; or $59.00 a month with no commitment. Either covers up to 4 users and 1 location. 5 to 10 users add $20.00 a month, and each 5 more users another $20.00. Each more location is $20.00 a month.",
    );
  });

  it("the first-year price discounts only the base plan, for 12 months", () => {
    const intro = (users: number, locations = 1) => planPrice(users, locations, P, "intro");
    expect([1, 4, 5, 10, 11].map((u) => intro(u).totalCents)).toEqual([4900, 4900, 6900, 6900, 8900]);
    expect(intro(1, 2).totalCents).toBe(6900);
    expect(intro(1).lines[0]).toMatchObject({ kind: "base", label: "No SAS Business, first-year price (up to 4 users, 1 location)", unitCents: 4900 });
    expect(introEndsAt(Date.parse("2026-12-09T15:00:00Z"), P)).toBe("2027-12-09T15:00:00.000Z");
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
