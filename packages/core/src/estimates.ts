import { invoiceTotals, type InvoiceTotals } from "./invoices.js";

/**
 * Estimates (owner, 2026-12-24): a price for a job, emailed as a private link. The client checks any optional
 * extras, types their name, and approves or declines. Approved, it becomes a booked job or an invoice.
 */
export const ESTIMATE_VALID_DAYS = [7, 14, 30, 60, 90] as const;
/** Days after sending when one friendly reminder goes out if there's no answer (0: none). */
export const ESTIMATE_REMIND_DAYS = [0, 2, 3, 5, 7, 14] as const;
export const MAX_ESTIMATE_LINES = 50;

export type EstimateState = "draft" | "sent" | "approved" | "declined" | "cancelled";
export type EstimateStatus = EstimateState | "expired";
export const ESTIMATE_STATUS_LABELS: Record<EstimateStatus, string> = {
  draft: "Draft",
  sent: "Waiting for an answer",
  approved: "Approved",
  declined: "Declined",
  expired: "Expired",
  cancelled: "Closed",
};

/** Good through its last day, in the business's own time zone. */
export const estimateStatus = (v: { state: EstimateState; expiresOn: string | null }, today: string): EstimateStatus =>
  v.state === "sent" && v.expiresOn !== null && v.expiresOn < today ? "expired" : v.state;

/** The estimate number as shown: EST-0042. */
export const formatEstimateNumber = (n: number): string => `EST-${String(n).padStart(4, "0")}`;

export interface EstimateLine {
  description: string;
  quantityHundredths: number;
  unitCents: number;
  taxable: boolean;
  /** An extra the client can check; not in the total until they do. */
  optional: boolean;
  chosen: boolean;
}

/** What the client agrees to pay: every regular line and the extras checked. */
export function estimateTotals(lines: readonly EstimateLine[], taxRateBps: number): InvoiceTotals {
  return invoiceTotals(lines.filter((l) => !l.optional || l.chosen), taxRateBps);
}

export type DepositKind = "percent" | "amount";
/** The deposit due after approving: a percent of the total or an amount, never more than the total. Under 50 cents, none (cards can't take it). */
export function estimateDeposit(totalCents: number, kind: DepositKind | null, value: number): number {
  if (!kind || value <= 0) return 0;
  const cents = Math.min(totalCents, kind === "percent" ? Math.round((totalCents * value) / 100) : value);
  return cents < 50 ? 0 : cents;
}
