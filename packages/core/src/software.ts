/**
 * Software company module (owner, 2026-12-12: "Can build a software company module that would fit
 * NoSASBusiness?"; answers: automatic books, subscriber numbers, customer accounts and sales tax by
 * state; for any software company, from its own Stripe account; owner and bookkeeper; all past
 * history; yearly plans spread over 12 months; look only, changes are made in Stripe).
 *
 * The rules here have no database: how a subscription payment becomes income, the monthly numbers
 * (recurring income, subscribers, trials, sign-ups, cancellations, churn) and each state's sales
 * threshold for out-of-state sellers.
 */
import { addMonths } from "./memberships.js";

export type SoftwareInterval = "day" | "week" | "month" | "year";

/** A subscription's price as one month's recurring income, in cents (a yearly price is a twelfth). */
export function monthlyCents(amountCents: number, interval: SoftwareInterval, count = 1): number {
  const n = Math.max(1, count);
  if (interval === "year") return Math.round(amountCents / (12 * n));
  if (interval === "month") return Math.round(amountCents / n);
  if (interval === "week") return Math.round((amountCents * 52) / (12 * n));
  return Math.round((amountCents * 365) / (12 * n));
}

/** Whole months from `start` up to `end` (a period of a year is 12), at least 1. */
export function monthsCovered(start: string, end: string): number {
  let n = 0;
  while (n < 120 && addMonths(start, n + 1) <= end) n++;
  return Math.max(1, n);
}

/**
 * When a paid subscription invoice counts as income. Cash basis: all of it on the day it's paid.
 * Accrual basis: a period of a month or less counts on the day it's paid; a longer one (a yearly
 * plan) is spread evenly, one part a month from the start of the period (the last part takes the
 * cents left over), and what isn't counted yet is owed to the customer (paid ahead).
 */
export function incomeSchedule(
  p: { paidDate: string; periodStart: string | null; periodEnd: string | null; amountCents: number },
  basis: "cash" | "accrual",
): Array<{ d: string; c: number }> {
  if (basis === "cash" || !p.periodStart || !p.periodEnd || p.amountCents === 0) return [{ d: p.paidDate, c: p.amountCents }];
  const months = monthsCovered(p.periodStart, p.periodEnd);
  if (months <= 1) return [{ d: p.paidDate, c: p.amountCents }];
  const part = Math.trunc(p.amountCents / months);
  const out: Array<{ d: string; c: number }> = [];
  for (let i = 0; i < months; i++) {
    out.push({ d: addMonths(p.periodStart, i), c: i === months - 1 ? p.amountCents - part * (months - 1) : part });
  }
  return out;
}

/** Paid ahead: what of a payment is not yet income on `day` (accrual basis). */
export function deferredOn(schedule: Array<{ d: string; c: number }>, paidDate: string, day: string): number {
  if (paidDate > day) return 0;
  return schedule.filter((s) => s.d > day).reduce((t, s) => t + s.c, 0);
}

// ---- Subscriber numbers -------------------------------------------------------------------

export type SoftwareSubStatus = "trialing" | "active" | "past_due" | "unpaid" | "canceled" | "incomplete" | "incomplete_expired" | "paused";

export interface SoftwareSubFacts {
  status: SoftwareSubStatus | string;
  /** The day it was created (a trial starts then). */
  created: string;
  /** The day paying starts: the trial's end, or the day it was created. */
  paidFrom: string;
  /** The day it ended, or null while it runs. */
  endedOn: string | null;
  /** One month's recurring income from it, in cents. */
  monthlyCents: number;
  hadTrial: boolean;
}

export interface SoftwareMonth {
  /** First day of the month, YYYY-MM-01. */
  month: string;
  /** Recurring income a month at the end of the month (or today, for this month). */
  mrrCents: number;
  /** Paying subscribers at the end of the month. */
  subscribers: number;
  /** On a free trial at the end of the month. */
  trialing: number;
  trialsStarted: number;
  /** Started paying this month. */
  newPaying: number;
  /** Paying subscribers who ended this month. */
  cancelled: number;
  /** Cancellations out of the paying subscribers at the start of the month, in tenths of a percent. */
  churnTenths: number;
}

const lastDayOf = (month: string) => {
  const next = addMonths(month, 1);
  const d = new Date(`${next}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** Never started paying: incomplete sign-ups, or trials that ended before paying. */
function everPaid(s: SoftwareSubFacts): boolean {
  if (s.status === "incomplete" || s.status === "incomplete_expired") return false;
  return !s.endedOn || s.endedOn > s.paidFrom;
}

const payingOn = (s: SoftwareSubFacts, day: string) => everPaid(s) && s.paidFrom <= day && (!s.endedOn || s.endedOn > day);
const trialOn = (s: SoftwareSubFacts, day: string) => s.hadTrial && s.created <= day && s.paidFrom > day && (!s.endedOn || s.endedOn > day);

/**
 * The numbers for each month, oldest first. Recurring income uses each subscription's current price
 * (Stripe's price history isn't kept), so a month before a price change shows the new price.
 */
export function softwareMonths(subs: SoftwareSubFacts[], months: string[], today: string): SoftwareMonth[] {
  return months.map((month) => {
    const end = lastDayOf(month);
    const day = end < today ? end : today;
    const startDay = (() => {
      const d = new Date(`${month}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    })();
    const paying = subs.filter((s) => payingOn(s, day));
    const atStart = subs.filter((s) => payingOn(s, startDay)).length;
    const cancelled = subs.filter((s) => everPaid(s) && s.endedOn && s.endedOn >= month && s.endedOn <= end && s.paidFrom < s.endedOn).length;
    return {
      month,
      mrrCents: paying.reduce((t, s) => t + s.monthlyCents, 0),
      subscribers: paying.length,
      trialing: subs.filter((s) => trialOn(s, day)).length,
      trialsStarted: subs.filter((s) => s.hadTrial && s.created >= month && s.created <= end).length,
      newPaying: subs.filter((s) => everPaid(s) && s.paidFrom >= month && s.paidFrom <= end && s.paidFrom <= today).length,
      cancelled,
      churnTenths: atStart === 0 ? 0 : Math.round((cancelled * 1000) / atStart),
    };
  });
}

/** "4.5%" for tenths of a percent. */
export const tenthsPercent = (t: number): string => `${Number((t / 10).toFixed(1))}%`;

// ---- Sales tax: each state's threshold for sellers outside it --------------------------------

export interface NexusRule {
  /** Sales into the state, in cents, that make an out-of-state seller collect its tax; null when the state has no sales tax. */
  salesCents: number | null;
  /** A number of sales that also counts, or null for none. */
  transactions: number | null;
  /** "or": either one counts; "and": both are needed. */
  join: "or" | "and";
}

const r = (dollars: number | null, transactions: number | null = null, join: "or" | "and" = "or"): NexusRule => ({ salesCents: dollars === null ? null : dollars * 100, transactions, join });

/**
 * Economic nexus thresholds (remote sellers), as published by the states and summarized by the
 * major sales tax services, checked 2026-12-12. States measure over different periods (the last or
 * this calendar year, or the last 12 months) and some count only taxable sales; the app compares
 * this calendar year and the last 12 months and warns early. Whether a state taxes software
 * subscriptions at all differs by state: ask an accountant before collecting.
 */
export const NEXUS_RULES: Record<string, NexusRule> = {
  AL: r(250_000), AK: r(100_000), AZ: r(100_000), AR: r(100_000, 200), CA: r(500_000), CO: r(100_000),
  CT: r(100_000, 200, "and"), DE: r(null), DC: r(100_000, 200), FL: r(100_000), GA: r(100_000, 200), HI: r(100_000, 200),
  ID: r(100_000), IL: r(100_000), IN: r(100_000), IA: r(100_000), KS: r(100_000), KY: r(100_000, 200),
  LA: r(100_000), ME: r(100_000), MD: r(100_000, 200), MA: r(100_000), MI: r(100_000, 200), MN: r(100_000, 200),
  MS: r(250_000), MO: r(100_000), MT: r(null), NE: r(100_000, 200), NV: r(100_000, 200), NH: r(null),
  NJ: r(100_000, 200), NM: r(100_000), NY: r(500_000, 100, "and"), NC: r(100_000), ND: r(100_000), OH: r(100_000, 200),
  OK: r(100_000), OR: r(null), PA: r(100_000), RI: r(100_000, 200), SC: r(100_000), SD: r(100_000),
  TN: r(100_000), TX: r(500_000), UT: r(100_000), VT: r(100_000, 200), VA: r(100_000, 200), WA: r(100_000),
  WV: r(100_000, 200), WI: r(100_000), WY: r(100_000),
};

/** Warn at this share of a threshold, in percent. */
export const NEXUS_WARN_PERCENT = 80;

export type NexusLevel = "home" | "no_tax" | "over" | "near" | "under";

/**
 * Where a state stands: the business's own state always counts (it's where the business is);
 * otherwise over, near (at 80% or more) or under its threshold, by the larger of the two periods.
 */
export function nexusStatus(state: string, homeState: string | null, salesCents: number, transactions: number): { level: NexusLevel; percent: number } {
  const rule = NEXUS_RULES[state];
  if (state === homeState) return { level: "home", percent: 100 };
  if (!rule || rule.salesCents === null) return { level: "no_tax", percent: 0 };
  const bySales = (salesCents * 100) / rule.salesCents;
  const byCount = rule.transactions ? (transactions * 100) / rule.transactions : 0;
  const percent = Math.floor(rule.join === "and" ? (rule.transactions ? Math.min(bySales, byCount) : bySales) : Math.max(bySales, byCount));
  if (percent >= 100) return { level: "over", percent };
  if (percent >= NEXUS_WARN_PERCENT) return { level: "near", percent };
  return { level: "under", percent };
}

/** "$100,000 or 200 sales" for a rule. */
export function nexusRuleText(rule: NexusRule | undefined): string {
  if (!rule || rule.salesCents === null) return "No state sales tax";
  const dollars = `$${(rule.salesCents / 100).toLocaleString("en-US")}`;
  return rule.transactions ? `${dollars} ${rule.join} ${rule.transactions} sales` : dollars;
}

export const NEXUS_LEVEL_LABEL: Record<NexusLevel, string> = {
  home: "Your state",
  no_tax: "No sales tax",
  over: "Over the threshold",
  near: "Close to the threshold",
  under: "Under",
};

/** Plain words for a Stripe subscription status. */
export const SOFTWARE_STATUS_LABEL: Record<string, string> = {
  trialing: "Free trial",
  active: "Paying",
  past_due: "Card failed",
  unpaid: "Unpaid",
  canceled: "Cancelled",
  incomplete: "Sign-up not finished",
  incomplete_expired: "Sign-up expired",
  paused: "Paused",
};
