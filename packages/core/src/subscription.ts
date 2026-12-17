/**
 * No SAS Business subscriptions (owner, 2026-11-29: a monthly subscription priced by number of users
 * and locations; prices set 2026-12-09). Change them here, in one place, and the app, the price
 * preview and the Stripe prices (made from these) all follow.
 *
 * Users come in tiers: the base plan covers up to 4; 5 to 10 is one tier more, then each 5 more
 * users (11 to 15, 16 to 20, ...) is another tier. Each tier and each location after the first adds
 * the same amount.
 *
 * Two ways to pay (owner, 2026-12-09): the first-year price ($49 base) with a 1-year commitment,
 * billed monthly, that moves to the regular price after 12 months; or the regular price ($59 base)
 * month to month. Only the base plan is discounted; tiers and locations cost the same either way.
 * A business can have the first-year price once. Cancelling during the commitment keeps the plan
 * running, and billing, until the 12 months are up.
 */
export const SUBSCRIPTION_PRICES = {
  /** The base plan each month, regular price: up to baseUsers users and one location. */
  baseCents: 5900,
  /** The base plan each month during the first year, with a 1-year commitment. */
  introBaseCents: 4900,
  /** How long the first-year price and its commitment last, in months. */
  introMonths: 12,
  /** Days before the first-year price ends that the owners are emailed. */
  introReminderDays: 30,
  /** Users the base plan includes. */
  baseUsers: 4,
  /** Each user tier above the base plan, each month. */
  userTierCents: 2000,
  /** The first tier runs from baseUsers + 1 to this many users. */
  firstTierMaxUsers: 10,
  /** Users in each tier after the first. */
  tierUsers: 5,
  /** Each location after the first, each month. */
  extraLocationCents: 2000,
  /** The live bank connection add-on (owner, 2026-12-14: "$9 option please"), each month, for up to bankLinkAccounts connected accounts. */
  bankLinkCents: 900,
  bankLinkAccounts: 5,
  /** Each connected account after bankLinkAccounts, each month. */
  bankLinkExtraCents: 200,
  /** Free days for a new business. */
  trialDays: 30,
  /** Days a failed card keeps everything working before the business becomes read-only. */
  graceDays: 7,
  /** True until the owner sets real prices (shown next to prices). */
  placeholder: false,
} as const;

export interface PlanLine {
  kind: "base" | "user_tiers" | "extra_locations" | "bank_link" | "bank_link_extra";
  label: string;
  quantity: number;
  unitCents: number;
  cents: number;
}

/** The prices' shape (numbers, so tests and previews can try other prices). */
export type SubscriptionPrices = { [K in keyof typeof SUBSCRIPTION_PRICES]: (typeof SUBSCRIPTION_PRICES)[K] extends number ? number : (typeof SUBSCRIPTION_PRICES)[K] };

/** "intro": the first-year price with its 1-year commitment. "monthly": the regular price, cancel any time. */
export type PlanTerm = "intro" | "monthly";

/** How many user tiers above the base plan this many users needs (0 up to baseUsers). */
export function userTiers(users: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): number {
  const u = Math.max(1, Math.floor(users));
  if (u <= p.baseUsers) return 0;
  if (u <= p.firstTierMaxUsers) return 1;
  return 1 + Math.ceil((u - p.firstTierMaxUsers) / p.tierUsers);
}

/** The most users a plan with this many tiers covers. */
export function tierMaxUsers(tiers: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): number {
  return tiers <= 0 ? p.baseUsers : p.firstTierMaxUsers + (tiers - 1) * p.tierUsers;
}

/**
 * What a business pays each month for this many users and locations (at least one of each), plus the live
 * bank connection add-on when it has connected accounts.
 */
export function planPrice(users: number, locations: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES, term: PlanTerm = "monthly", bankAccounts = 0): { lines: PlanLine[]; totalCents: number } {
  const l = Math.max(1, Math.floor(locations));
  const base = term === "intro" ? p.introBaseCents : p.baseCents;
  const label = `No SAS Business${term === "intro" ? ", first-year price" : ""} (up to ${p.baseUsers} users, 1 location)`;
  const lines: PlanLine[] = [{ kind: "base", label, quantity: 1, unitCents: base, cents: base }];
  const t = userTiers(users, p);
  if (t > 0) {
    const from = tierMaxUsers(t - 1, p) + 1;
    lines.push({ kind: "user_tiers", label: `Users ${from} to ${tierMaxUsers(t, p)}`, quantity: t, unitCents: p.userTierCents, cents: t * p.userTierCents });
  }
  if (l > 1) lines.push({ kind: "extra_locations", label: `${l - 1} more ${l - 1 === 1 ? "location" : "locations"}`, quantity: l - 1, unitCents: p.extraLocationCents, cents: (l - 1) * p.extraLocationCents });
  const b = Math.max(0, Math.floor(bankAccounts));
  if (b > 0) lines.push({ kind: "bank_link", label: `Live bank connection (up to ${p.bankLinkAccounts} accounts)`, quantity: 1, unitCents: p.bankLinkCents, cents: p.bankLinkCents });
  if (b > p.bankLinkAccounts) {
    const extra = b - p.bankLinkAccounts;
    lines.push({ kind: "bank_link_extra", label: `${extra} more connected ${extra === 1 ? "account" : "accounts"}`, quantity: extra, unitCents: p.bankLinkExtraCents, cents: extra * p.bankLinkExtraCents });
  }
  return { lines, totalCents: lines.reduce((t2, x) => t2 + x.cents, 0) };
}

/** The prices in a sentence, for the Plan page and the admin page. */
export function planPriceText(p: SubscriptionPrices = SUBSCRIPTION_PRICES): string {
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  return `${money(p.introBaseCents)} a month for the first year with a 1-year commitment, then ${money(p.baseCents)} a month; or ${money(p.baseCents)} a month with no commitment. Either covers up to ${p.baseUsers} users and 1 location. ${p.baseUsers + 1} to ${p.firstTierMaxUsers} users add ${money(p.userTierCents)} a month, and each ${p.tierUsers} more users another ${money(p.userTierCents)}. Each more location is ${money(p.extraLocationCents)} a month.`;
}

/** When a first-year price that starts at `startMs` ends: the same day introMonths later (UTC). */
export function introEndsAt(startMs: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): string {
  const d = new Date(startMs);
  d.setUTCMonth(d.getUTCMonth() + p.introMonths);
  return d.toISOString();
}

/** Where a business's plan stands. "none": never subscribed (on its free trial, or past it). */
/** "practice": the practice business for testers (fake data, never billed, nothing leaves the app). */
export type PlanStatus = "none" | "active" | "past_due" | "canceled" | "comped" | "practice";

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
    case "practice":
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
