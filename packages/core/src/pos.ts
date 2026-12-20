/**
 * Point of sale money math. Every amount is a whole number of cents, so totals
 * are never off by a penny. Tax is a rate in basis points (8.25% = 825).
 */

import { reachBy } from "./phone-contact.js";

export const PAYMENT_METHODS = ["cash", "check", "venmo", "cashapp", "card_external", "other", "package", "gift", "credit", "card_online", "later"] as const;
/** Methods that bring in money (package sessions and gift certificates pay from money already received). */
export const MONEY_METHODS = ["cash", "check", "venmo", "cashapp", "card_external", "other"] as const;
/**
 * Every method that brings in money, for totals and reports: MONEY_METHODS plus cards paid online
 * through Stripe. (MONEY_METHODS alone is what staff can choose to pay back with; a Stripe payment
 * can't be typed in or paid back by hand.)
 */
export const MONEY_IN_METHODS = [...MONEY_METHODS, "card_online"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  check: "Check",
  venmo: "Venmo",
  cashapp: "Cash App",
  card_external: "Card (other device)",
  other: "Other",
  package: "Package session",
  gift: "Gift certificate",
  credit: "Account credit",
  card_online: "Card online (Stripe)",
  later: "Card, charge later",
};

/**
 * Card, charge later (owner, 2026-12-20): when a card can't be charged, the sale is finished and the
 * amount waits as money the client owes. Staff say why; the list of cards to charge shows it.
 */
export const LATER_REASONS = ["card_service", "reader", "internet", "other"] as const;
export type LaterReason = (typeof LATER_REASONS)[number];
export const LATER_REASON_LABELS: Record<LaterReason, string> = {
  card_service: "Card payments are down",
  reader: "Card reader isn't working",
  internet: "No internet",
  other: "Something else",
};
/** How a card to charge was paid in the end, when it wasn't by its pay link. */
export const LATER_PAID_METHODS = ["card_external", "cash", "check", "venmo", "cashapp", "other"] as const;
export type LaterPaidMethod = (typeof LATER_PAID_METHODS)[number];

export interface SaleLine {
  /** "surcharge": the credit card surcharge, added by the app (never discounted or taxed). */
  kind: "service" | "product" | "custom" | "package" | "gift" | "fee" | "membership" | "surcharge";
  name: string;
  unitCents: number;
  quantity: number;
  taxable: boolean;
  /** Discount on this line, in cents. */
  discountCents?: number;
}

export interface SaleInput {
  lines: SaleLine[];
  /** Discount on the whole sale, in cents (shared across lines before tax). */
  orderDiscountCents?: number;
  tipCents?: number;
  taxRateBps?: number;
}

export interface SaleTotals {
  /** Items before discounts (the surcharge is not in it). */
  subtotalCents: number;
  /** Credit card surcharge lines, added after tax and tip. */
  surchargeCents: number;
  discountCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
}

const isCents = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 100_000_000;

/** Returns a plain-language problem, or null when the sale makes sense. */
export function validateSale(input: SaleInput): string | null {
  if (input.lines.length === 0) return "Add at least one item.";
  if (input.lines.length > 100) return "A sale can have at most 100 items.";
  for (const l of input.lines) {
    if (!l.name.trim()) return "Every item needs a name.";
    if (!isCents(l.unitCents)) return "Prices must be zero or more.";
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 999) return "Quantities must be between 1 and 999.";
    if (l.discountCents !== undefined && (!isCents(l.discountCents) || l.discountCents > l.unitCents * l.quantity)) {
      return `The discount on ${l.name} is more than its price.`;
    }
  }
  const lineTotal = input.lines.filter((l) => l.kind !== "surcharge").reduce((s, l) => s + l.unitCents * l.quantity - (l.discountCents ?? 0), 0);
  if (input.orderDiscountCents !== undefined && (!isCents(input.orderDiscountCents) || input.orderDiscountCents > lineTotal)) {
    return "The discount is more than the sale.";
  }
  if (input.tipCents !== undefined && !isCents(input.tipCents)) return "The tip must be zero or more.";
  if (input.taxRateBps !== undefined && (!Number.isInteger(input.taxRateBps) || input.taxRateBps < 0 || input.taxRateBps > 3000)) {
    return "The tax rate must be between 0% and 30%.";
  }
  return null;
}

/** Rounds half up (the usual rule for sales tax). */
const roundHalfUp = (numerator: number, denominator: number) => Math.floor((numerator * 2 + denominator) / (denominator * 2));

export function computeTotals(input: SaleInput): SaleTotals {
  // Credit card surcharges are added on top: no discount share and no tax.
  const surcharge = input.lines.filter((l) => l.kind === "surcharge").reduce((s, l) => s + l.unitCents * l.quantity, 0);
  const lines = input.lines.filter((l) => l.kind !== "surcharge");
  const nets = lines.map((l) => l.unitCents * l.quantity - (l.discountCents ?? 0));
  const lineDiscounts = lines.reduce((s, l) => s + (l.discountCents ?? 0), 0);
  const gross = lines.reduce((s, l) => s + l.unitCents * l.quantity, 0);
  const afterLines = nets.reduce((a, b) => a + b, 0);
  const order = input.orderDiscountCents ?? 0;

  // Share the order discount across lines in proportion to their price, so tax
  // applies only to what taxable items really cost. The last line takes any
  // leftover cent so the shares add up exactly.
  let taxableBase = 0;
  let shared = 0;
  nets.forEach((net, i) => {
    const share = i === nets.length - 1 ? order - shared : afterLines === 0 ? 0 : Math.floor((order * net) / afterLines);
    shared += share;
    if (lines[i]!.taxable) taxableBase += net - share;
  });
  const taxCents = roundHalfUp(Math.max(0, taxableBase) * (input.taxRateBps ?? 0), 10000);
  const tipCents = input.tipCents ?? 0;
  return {
    subtotalCents: gross,
    surchargeCents: surcharge,
    discountCents: lineDiscounts + order,
    taxCents,
    tipCents,
    totalCents: afterLines - order + taxCents + tipCents + surcharge,
  };
}

export interface Tender {
  method: PaymentMethod;
  amountCents: number;
  /** Cash only: how much the client handed over. */
  tenderedCents?: number;
  /** Check number, or a short reference for Venmo/Cash App. Never health details. */
  reference?: string;
}

/** Checks the payments cover the sale exactly, and works out change for cash. */
export function checkPayments(totalCents: number, tenders: Tender[]): { problem: string | null; changeCents: number } {
  if (tenders.length > 10) return { problem: "Use at most 10 payments for one sale.", changeCents: 0 };
  let change = 0;
  for (const t of tenders) {
    if (!PAYMENT_METHODS.includes(t.method)) return { problem: "Choose a payment method.", changeCents: 0 };
    if (!isCents(t.amountCents) || t.amountCents === 0) return { problem: "Each payment must be more than $0.00.", changeCents: 0 };
    if (t.tenderedCents !== undefined) {
      if (t.method !== "cash") return { problem: "Only cash can have change.", changeCents: 0 };
      if (!isCents(t.tenderedCents) || t.tenderedCents < t.amountCents) return { problem: "The cash given is less than the amount paid in cash.", changeCents: 0 };
      change += t.tenderedCents - t.amountCents;
    }
    if (t.reference !== undefined && t.reference.length > 60) return { problem: "Keep references to 60 characters.", changeCents: 0 };
  }
  const paid = tenders.reduce((s, t) => s + t.amountCents, 0);
  if (paid !== totalCents) {
    return {
      problem: paid < totalCents ? `${formatCents(totalCents - paid)} is still to be paid.` : `The payments are ${formatCents(paid - totalCents)} more than the total.`,
      changeCents: 0,
    };
  }
  return { problem: null, changeCents: change };
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}

/** "12", "12.5", "$1,234.56" -> cents; null when it is not an amount. */
export function parseDollars(text: string): number | null {
  const t = text.replace(/[$,\s]/g, "");
  if (!/^\d{1,7}(\.\d{0,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

/** Percent text ("8.25") -> basis points (825). */
export function parsePercentBps(text: string): number | null {
  const t = text.replace(/[%\s]/g, "");
  if (!/^\d{1,2}(\.\d{0,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

// ---- Venmo and Cash App ----------------------------------------------------------

export function isVenmoUsername(v: string): boolean {
  return /^[A-Za-z0-9_-]{5,30}$/.test(v);
}

export function isCashtag(v: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]{0,19}$/.test(v);
}

/**
 * Pay links with the amount filled in. No note is added on purpose: Venmo notes
 * can be public, and must never mention a service or anything about health.
 */
export function venmoPayLink(username: string, cents: number): string {
  return `https://venmo.com/${encodeURIComponent(username)}?txn=pay&amount=${(cents / 100).toFixed(2)}`;
}

export function cashAppPayLink(cashtag: string, cents: number): string {
  return `https://cash.app/$${encodeURIComponent(cashtag)}/${(cents / 100).toFixed(2)}`;
}

// ---- Packages (prepaid sessions) --------------------------------------------------------

/**
 * What one more session of a package is worth, so revenue is recognized in
 * exact cents: every session is price / sessions rounded down, and the last
 * session takes whatever is left (an $800 10-pack: nine at $80.00, one at $80.00;
 * a $100 3-pack: $33.33, $33.33, $33.34).
 */
export function nextSessionValue(priceCents: number, sessionsTotal: number, sessionsUsed: number, valueUsedCents: number, rateCents?: number | null): number {
  const left = sessionsTotal - sessionsUsed;
  if (left <= 0) return 0;
  if (left === 1) return priceCents - valueUsedCents;
  // After a correction, the value left is split over the sessions left (rateCents each).
  if (rateCents != null) return Math.min(rateCents, priceCents - valueUsedCents);
  return Math.floor(priceCents / sessionsTotal);
}

// ---- Gift certificates ----------------------------------------------------------------

/** Letters and digits that cannot be confused when read aloud or typed (no 0/O, 1/I/L). */
const GIFT_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A new code like GFT-7K3M-Q9XD-2WPA (12 random characters: about 10^17 possibilities). */
export function newGiftCode(randomBytes: (n: number) => Uint8Array): string {
  const chars: string[] = [];
  while (chars.length < 12) {
    for (const b of randomBytes(16)) {
      // Rejection sampling keeps every character equally likely.
      if (b < 248 && chars.length < 12) chars.push(GIFT_ALPHABET[b % 31]!);
    }
  }
  return `GFT-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

/** Turns what someone typed ("gft 7k3m q9xd 2wpa") into the stored form, or null. */
export function normalizeGiftCode(input: string): string | null {
  let t = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (t.startsWith("GFT")) t = t.slice(3);
  if (t.length !== 12 || [...t].some((c) => !GIFT_ALPHABET.includes(c))) return null;
  return `GFT-${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8, 12)}`;
}


/**
 * The last day a certificate sold on `soldOn` (YYYY-MM-DD) can be used, `years` later; null when it never expires.
 * One sold on February 29 lasts until March 1, so it is never short of the full years.
 */
export function giftExpiresOn(soldOn: string, years: number | null | undefined): string | null {
  if (!years) return null;
  const d = new Date(Date.UTC(+soldOn.slice(0, 4) + years, +soldOn.slice(5, 7) - 1, +soldOn.slice(8, 10)));
  return d.toISOString().slice(0, 10);
}

/** Whether a certificate can no longer be used on `today` (both YYYY-MM-DD; it is good through its last day). */
export const giftExpired = (expiresOn: string | null | undefined, today: string): boolean => !!expiresOn && today > expiresOn;

/** "December 9, 2031" from 2031-12-09. */
export function giftLongDate(ymd: string): string {
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${months[+ymd.slice(5, 7) - 1]} ${+ymd.slice(8, 10)}, ${ymd.slice(0, 4)}`;
}

/** The expiration line printed on every certificate (required to be shown when there is one). */
export const giftExpiryText = (expiresOn: string | null | undefined): string =>
  expiresOn ? `Expires ${giftLongDate(expiresOn)}.` : "This certificate does not expire.";

/** The same words for a certificate not sold yet (selling screens and the online buy page). */
export const giftExpiryRule = (years: number | null | undefined): string =>
  years ? `Gift certificates expire ${years} years after purchase.` : "Gift certificates do not expire.";

/** How the recipient uses it, the same words on the certificate, its PDF and its email. */
export const giftHowTo = (phone: string | null | undefined, via: string | null | undefined, expiresOn: string | null | undefined): string =>
  `${phone ? `To book, ${reachBy(via, phone)} and mention your gift certificate. ` : ""}Show this code when you book or check out. ${giftExpiryText(expiresOn)}`;


// ---- Account credit -----------------------------------------------------------------

export const CREDIT_KINDS = ["opening", "received", "used", "returned", "paid_back", "adjusted", "reward"] as const;
export type CreditKind = (typeof CREDIT_KINDS)[number];
export const CREDIT_KIND_LABELS: Record<CreditKind, string> = {
  opening: "Balance brought over",
  received: "Paid ahead",
  used: "Used",
  returned: "Put back on account",
  paid_back: "Paid back",
  adjusted: "Correction",
  reward: "Reward",
};
/** How money comes in or goes out for account credit (sales methods plus bank transfer and Zelle). */
export const CREDIT_MONEY_METHODS = ["cash", "check", "venmo", "cashapp", "card_external", "bank", "zelle", "other"] as const;
export type CreditMoneyMethod = (typeof CREDIT_MONEY_METHODS)[number];
export const CREDIT_MONEY_METHOD_LABELS: Record<CreditMoneyMethod, string> = {
  cash: "Cash",
  check: "Check",
  venmo: "Venmo",
  cashapp: "Cash App",
  card_external: "Card (other device)",
  bank: "Bank transfer",
  zelle: "Zelle",
  other: "Other",
};
