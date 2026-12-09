/**
 * No SAS Business subscriptions (owner, 2026-11-29: a monthly subscription priced by number of users
 * and locations). These prices are PLACEHOLDERS until the owner sets them: change them here, in one
 * place, and the app, the price preview and the Stripe prices (made from these) all follow.
 */
export const SUBSCRIPTION_PRICES = {
  /** The base plan each month: one user and one location included. */
  baseCents: 3900,
  /** Each user after the first, each month. */
  extraUserCents: 1500,
  /** Each location after the first, each month. */
  extraLocationCents: 2500,
  /** Free days for a new business. */
  trialDays: 30,
  /** Days a failed card keeps everything working before the business becomes read-only. */
  graceDays: 7,
  /** Shown everywhere a price is, until the owner sets real prices. */
  placeholder: true,
} as const;

export interface PlanLine {
  kind: "base" | "extra_users" | "extra_locations";
  label: string;
  quantity: number;
  unitCents: number;
  cents: number;
}

/** What a business pays each month for this many users and locations (at least one of each). */
/** The prices' shape (numbers, so tests and previews can try other prices). */
export type SubscriptionPrices = { [K in keyof typeof SUBSCRIPTION_PRICES]: (typeof SUBSCRIPTION_PRICES)[K] extends number ? number : (typeof SUBSCRIPTION_PRICES)[K] };

export function planPrice(users: number, locations: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): { lines: PlanLine[]; totalCents: number } {
  const u = Math.max(1, Math.floor(users));
  const l = Math.max(1, Math.floor(locations));
  const lines: PlanLine[] = [{ kind: "base", label: "No SAS Business (1 user, 1 location)", quantity: 1, unitCents: p.baseCents, cents: p.baseCents }];
  if (u > 1) lines.push({ kind: "extra_users", label: `${u - 1} more ${u - 1 === 1 ? "user" : "users"}`, quantity: u - 1, unitCents: p.extraUserCents, cents: (u - 1) * p.extraUserCents });
  if (l > 1) lines.push({ kind: "extra_locations", label: `${l - 1} more ${l - 1 === 1 ? "location" : "locations"}`, quantity: l - 1, unitCents: p.extraLocationCents, cents: (l - 1) * p.extraLocationCents });
  return { lines, totalCents: lines.reduce((t, x) => t + x.cents, 0) };
}

/** Where a business's plan stands. "none": never subscribed (on its free trial, or past it). */
export type PlanStatus = "none" | "active" | "past_due" | "canceled" | "comped";

export interface PlanState {
  status: PlanStatus;
  /** When the free trial ends (ISO time). */
  trialEndsAt: string;
  /** When a payment first failed (ISO time), for past_due. */
  pastDueSince?: string | null;
  /** When a canceled plan's paid time runs out (ISO time). */
  periodEnd?: string | null;
}

export interface PlanAccess {
  /** Read-only: they can see and download everything, but not add or change anything. */
  readOnly: boolean;
  /** Days until it becomes read-only, when that's coming (rounded up); null when it isn't. */
  daysLeft: number | null;
  /** Why, in a few words (for the banner). */
  reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null;
}

const DAY = 86_400_000;

/** Whether a business can add and change things now, and how long until that ends. */
export function planAccess(s: PlanState, now: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): PlanAccess {
  const left = (until: number): PlanAccess["daysLeft"] => Math.max(0, Math.ceil((until - now) / DAY));
  switch (s.status) {
    case "comped":
    case "active":
      return { readOnly: false, daysLeft: null, reason: null };
    case "past_due": {
      const until = Date.parse(s.pastDueSince ?? new Date(now).toISOString()) + p.graceDays * DAY;
      return now < until ? { readOnly: false, daysLeft: left(until), reason: "payment_failed" } : { readOnly: true, daysLeft: null, reason: "payment_failed" };
    }
    case "canceled": {
      const until = s.periodEnd ? Date.parse(s.periodEnd) : now;
      return now < until ? { readOnly: false, daysLeft: left(until), reason: "canceled" } : { readOnly: true, daysLeft: null, reason: "canceled" };
    }
    default: {
      const until = Date.parse(s.trialEndsAt);
      return now < until ? { readOnly: false, daysLeft: left(until), reason: "trial" } : { readOnly: true, daysLeft: null, reason: "trial_over" };
    }
  }
}

/** Maps a Stripe subscription status onto ours. */
export function planStatusFromStripe(stripeStatus: string): PlanStatus {
  if (stripeStatus === "active" || stripeStatus === "trialing") return "active";
  if (stripeStatus === "past_due" || stripeStatus === "unpaid" || stripeStatus === "incomplete") return "past_due";
  if (stripeStatus === "canceled" || stripeStatus === "incomplete_expired" || stripeStatus === "paused") return "canceled";
  return "none";
}
