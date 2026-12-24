/**
 * No SAS Business subscriptions (owner, 2026-11-29: a monthly subscription priced by number of people
 * and locations). Change them here, in one place, and the app, the price preview and the Stripe prices
 * (made from these) all follow.
 *
 * Plans (owner, 2026-12-20: "I like your suggestion", Solo $49 and Team $99): one price with everything in it
 * except texting, which is an add-on (owner, 2026-12-24; texting.ts), because each business needs its own number. Solo is one person; Team covers up to 5 people, and each 5 more people
 * (6 to 10, 11 to 15, ...) add the same amount. Each location after the first adds the same amount too.
 * The plan follows the team: adding a second person moves Solo to Team.
 *
 * Who counts: everyone on the team except accountants (they only look, and join free).
 * The live bank connection is included for up to bankLinkAccounts connected accounts; each one after
 * that costs a little each month.
 *
 * Two ways to pay (owner, 2026-12-20): month to month, cancel any time; or the year paid up front for
 * yearPaidMonths months' price (about 2 months free), ending at the end of the paid year. No commitments.
 * (Until 2026-12-20 there was a $49 first-year price with a 1-year commitment; it's gone.)
 */
export const SUBSCRIPTION_PRICES = {
  /** Solo each month: one person, one location. */
  soloCents: 4900,
  /** People Solo covers. */
  soloUsers: 1,
  /** Team each month: up to teamUsers people, one location. */
  teamCents: 9900,
  /** People Team covers before the first group of more people. */
  teamUsers: 5,
  /** Each group of tierUsers more people, each month. */
  userTierCents: 2000,
  /** People in each group above Team. */
  tierUsers: 5,
  /** Each location after the first, each month. */
  extraLocationCents: 2000,
  /** Connected bank accounts included in every plan. */
  bankLinkAccounts: 5,
  /** Each connected account after bankLinkAccounts, each month. */
  bankLinkExtraCents: 200,
  /** Paying for the year up front costs this many months (12 months for the price of 10). */
  yearPaidMonths: 10,
  /** Texting (an add-on): once to set up, then each month once the business's number is approved. */
  textingSetupCents: 2500,
  textingCents: 1500,
  /** Texts in each month of it, and each one past them for a business that chose to pay for more. */
  textingIncluded: 500,
  textingExtraCents: 3,
  /** Free days for a new business. */
  trialDays: 30,
  /** Days a failed card keeps everything working before the business becomes read-only. */
  graceDays: 7,
  /** True until the owner sets real prices (shown next to prices). */
  placeholder: false,
} as const;

export interface PlanLine {
  kind: "solo" | "team" | "user_tiers" | "extra_locations" | "bank_link_extra" | "texting";
  label: string;
  quantity: number;
  /** Per month, or per year when paying for the year. */
  unitCents: number;
  cents: number;
}

/** The prices' shape (numbers, so tests and previews can try other prices). */
export type SubscriptionPrices = { [K in keyof typeof SUBSCRIPTION_PRICES]: (typeof SUBSCRIPTION_PRICES)[K] extends number ? number : (typeof SUBSCRIPTION_PRICES)[K] };

/** "monthly": month to month, cancel any time. "yearly": the year paid up front. */
export type PlanTerm = "monthly" | "yearly";
/** The plan a team this size is on. */
export type PlanName = "solo" | "team";

/** A saved term, read safely (the old first-year price, "intro", is month to month now). */
export function planTerm(v: string | null | undefined): PlanTerm {
  return v === "yearly" ? "yearly" : "monthly";
}

/** Solo for one person, Team for more. */
export function planName(users: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): PlanName {
  return Math.max(1, Math.floor(users)) <= p.soloUsers ? "solo" : "team";
}

/** How many groups of more people above Team this many people needs (0 up to teamUsers). */
export function userTiers(users: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): number {
  const u = Math.max(1, Math.floor(users));
  return u <= p.teamUsers ? 0 : Math.ceil((u - p.teamUsers) / p.tierUsers);
}

/** The most people a Team plan with this many groups covers. */
export function tierMaxUsers(tiers: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES): number {
  return p.teamUsers + Math.max(0, tiers) * p.tierUsers;
}

/**
 * What a business pays each period (a month, or a year when paying for the year) for this many people and
 * locations (at least one of each), connected bank accounts, and texting when it's on. `monthlyCents` is the same, a month.
 */
export function planPrice(users: number, locations: number, p: SubscriptionPrices = SUBSCRIPTION_PRICES, term: PlanTerm = "monthly", bankAccounts = 0, texting = false): { lines: PlanLine[]; totalCents: number; monthlyCents: number; plan: PlanName } {
  const k = term === "yearly" ? p.yearPaidMonths : 1;
  const l = Math.max(1, Math.floor(locations));
  const plan = planName(users, p);
  const base = plan === "solo" ? p.soloCents : p.teamCents;
  const label = plan === "solo" ? "Solo (1 person, 1 location)" : `Team (up to ${p.teamUsers} people, 1 location)`;
  const lines: PlanLine[] = [{ kind: plan, label, quantity: 1, unitCents: base * k, cents: base * k }];
  const t = userTiers(users, p);
  if (t > 0) {
    lines.push({ kind: "user_tiers", label: `People ${p.teamUsers + 1} to ${tierMaxUsers(t, p)}`, quantity: t, unitCents: p.userTierCents * k, cents: t * p.userTierCents * k });
  }
  if (l > 1) lines.push({ kind: "extra_locations", label: `${l - 1} more ${l - 1 === 1 ? "location" : "locations"}`, quantity: l - 1, unitCents: p.extraLocationCents * k, cents: (l - 1) * p.extraLocationCents * k });
  const b = Math.max(0, Math.floor(bankAccounts));
  if (b > p.bankLinkAccounts) {
    const extra = b - p.bankLinkAccounts;
    lines.push({ kind: "bank_link_extra", label: `${extra} more connected bank ${extra === 1 ? "account" : "accounts"}`, quantity: extra, unitCents: p.bankLinkExtraCents * k, cents: extra * p.bankLinkExtraCents * k });
  }
  if (texting) lines.push({ kind: "texting", label: `Texting (${p.textingIncluded} texts a month)`, quantity: 1, unitCents: p.textingCents * k, cents: p.textingCents * k });
  const totalCents = lines.reduce((t2, x) => t2 + x.cents, 0);
  return { lines, totalCents, monthlyCents: Math.round(totalCents / k), plan };
}

/** The prices in a few sentences, for the Plan page, the terms and the admin page. */
export function planPriceText(p: SubscriptionPrices = SUBSCRIPTION_PRICES): string {
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  return (
    `Solo: ${money(p.soloCents)} a month for 1 person. Team: ${money(p.teamCents)} a month for up to ${p.teamUsers} people; each ${p.tierUsers} more people add ${money(p.userTierCents)} a month. ` +
    `Each more location is ${money(p.extraLocationCents)} a month. Included: forms, notes, accounting, HR, every other tool and the live bank connection for up to ${p.bankLinkAccounts} accounts (${money(p.bankLinkExtraCents)} a month for each one after). ` +
    `Texting is the one add-on: ${money(p.textingSetupCents)} once, then ${money(p.textingCents)} a month with ${p.textingIncluded} texts. ` +
    `Accountants join free. Pay month to month and cancel any time, or pay for the year up front and get 12 months for the price of ${p.yearPaidMonths}.`
  );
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
