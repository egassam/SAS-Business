import { api, type BrandPalette } from "./api";

/** What the client's pay page shows: no client name or services, only what is owed. */
export interface PayInvoice {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  invoiceNumber: string;
  dueDate: string;
  totalCents: number;
  balanceCents: number;
  void: boolean;
  cardsOn: boolean;
  publishableKey: string | null;
  /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
  feeBps: number;
  surchargeNotice: string | null;
  /** The ways to pay here: card, plus a bank account (us_bank_account) and Cash App Pay (cashapp) where turned on. */
  methodTypes?: string[];
  /** A bank payment sent and still clearing. */
  bankPendingCents?: number;
}
export type PayResult = { status: "paid"; balanceCents: number } | { status: "action"; attemptId: string; clientSecret: string } | { status: "failed"; message: string } | { status: "pending"; message: string };

export const invoicePay = {
  load: (token: string) => api<PayInvoice>(`/api/pay/${token}`),
  quote: (token: string, confirmationTokenId: string) =>
    api<{ amountCents: number; feeCents: number; totalCents: number; feeLabel: string }>(`/api/pay/${token}/quote`, { body: { confirmationTokenId } }),
  pay: (token: string, body: { confirmationTokenId: string; expectedCents: number; expectedTotalCents?: number }) => api<PayResult>(`/api/pay/${token}`, { body }),
  finish: (token: string, attemptId: string) => api<PayResult>(`/api/pay/${token}/attempts/${attemptId}/finish`, { method: "POST", body: {} }),
};
