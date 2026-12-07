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
