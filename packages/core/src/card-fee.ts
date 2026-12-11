/**
 * The card fee a buyer pays online (owner, 2026-12-07: "Can we make the customers pay for the
 * credit card processing fees?"). Card network rules: credit cards only, never debit or prepaid
 * cards; at most 3%; shown before paying, as its own line.
 */
export const MAX_CARD_FEE_BPS = 300;

/** Stripe's card.funding: "credit", "debit", "prepaid" or "unknown". */
export type CardFunding = "credit" | "debit" | "prepaid" | "unknown";

/** The fee in cents for this card, rounded to the nearest cent. Zero for anything but a credit card. */
export function cardFeeCents(amountCents: number, feeBps: number, funding: CardFunding | string | null | undefined): number {
  if (funding !== "credit" || feeBps <= 0) return 0;
  return Math.round((amountCents * Math.min(feeBps, MAX_CARD_FEE_BPS)) / 10_000);
}

/** "3%" or "2.5%" for a fee in hundredths of a percent. */
export function feePercentText(feeBps: number): string {
  return `${Number((feeBps / 100).toFixed(2))}%`;
}

/**
 * The credit card surcharge for the whole business (owner, 2026-12-11: QR checkout, invoice pay links
 * and online gift certificates; starts on a set date because Visa and Mastercard need 30 days' notice).
 */
export interface Surcharge {
  /** Hundredths of a percent; 0 is off. */
  bps: number;
  /** The first day it is charged (business's own date), or null for "already on". */
  startsOn: string | null;
}

/** The rate charged today: the business's rate once its start date has come, otherwise 0. */
export function surchargeBpsOn(s: Surcharge, today: string): number {
  if (s.bps <= 0) return 0;
  if (s.startsOn && today < s.startsOn) return 0;
  return Math.min(s.bps, MAX_CARD_FEE_BPS);
}

/** The receipt line: "Credit card surcharge (3%)". */
export const surchargeLabel = (bps: number): string => `Credit card surcharge (${feePercentText(bps)})`;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (ymd: string) => `${MONTHS[+ymd.slice(5, 7) - 1]} ${+ymd.slice(8, 10)}, ${ymd.slice(0, 4)}`;

/**
 * The advance notice customers see (booking page, pay pages, emails, the printed sign), or null when
 * there is no surcharge. Before the start date it says when it starts.
 */
export function surchargeNotice(s: Surcharge, today: string): string | null {
  if (s.bps <= 0) return null;
  const pct = feePercentText(Math.min(s.bps, MAX_CARD_FEE_BPS));
  const rule = `a ${pct} surcharge applies to credit card payments. There is no surcharge on debit cards or cash.`;
  if (s.startsOn && today < s.startsOn) return `Starting ${longDate(s.startsOn)}, ${rule}`;
  return `A ${rule.slice(2)}`;
}
