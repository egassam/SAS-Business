/**
 * Ways to pay online through the business's Stripe account (owner, 2026-12-22: "Build ach and cash app"):
 * cards always; a bank account (ACH) and Cash App Pay when the business turns them on. A bank payment takes
 * 3-5 business days to clear and counts as paid only then. No card surcharge on either.
 */
export type OnlineType = "card" | "us_bank_account" | "cashapp";

export const ONLINE_TYPE_LABELS: Record<OnlineType, string> = {
  card: "Card",
  us_bank_account: "Bank account (ACH)",
  cashapp: "Cash App Pay",
};

export function isOnlineType(v: unknown): v is OnlineType {
  return v === "card" || v === "us_bank_account" || v === "cashapp";
}

/** The Stripe payment method types a business takes online, cards first. */
export function onlineTypes(b: { achPayments: boolean; cashAppPayments: boolean }): OnlineType[] {
  return ["card", ...(b.achPayments ? (["us_bank_account"] as const) : []), ...(b.cashAppPayments ? (["cashapp"] as const) : [])];
}

/** "Card", "Bank account (ACH)" or "Cash App Pay" for a payment made online (an old payment has no type: a card). */
export function onlineTypeLabel(t: string | null | undefined): string {
  return isOnlineType(t) ? ONLINE_TYPE_LABELS[t] : "Card";
}

/** Shown while a bank payment clears. */
export const BANK_PENDING_TEXT = "Bank payments take 3 to 5 business days to clear. It counts as paid once it clears; you'll get an email then.";
