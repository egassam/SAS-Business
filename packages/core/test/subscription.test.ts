import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PRICES, planAccess, planPrice, planStatusFromStripe } from "../src/subscription.js";

const P = { ...SUBSCRIPTION_PRICES, baseCents: 4000, extraUserCents: 1000, extraLocationCents: 2000 };
const DAY = 86_400_000;
const now = Date.parse("2026-12-09T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("subscription prices", () => {
  it("prices by users and locations, one of each included", () => {
    expect(planPrice(1, 1, P)).toEqual({ lines: [expect.objectContaining({ kind: "base", cents: 4000 })], totalCents: 4000 });
    const p = planPrice(3, 2, P);
    expect(p.lines.map((l) => [l.kind, l.quantity, l.cents, l.label])).toEqual([
      ["base", 1, 4000, "No SAS Business (1 user, 1 location)"],
      ["extra_users", 2, 2000, "2 more users"],
      ["extra_locations", 1, 2000, "1 more location"],
    ]);
    expect(p.totalCents).toBe(8000);
    expect(planPrice(0, 0, P).totalCents).toBe(4000);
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
