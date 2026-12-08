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
}
export type PayResult = { status: "paid"; balanceCents: number } | { status: "action"; attemptId: string; clientSecret: string } | { status: "failed"; message: string };

export const invoicePay = {
  load: (token: string) => api<PayInvoice>(`/api/pay/${token}`),
  pay: (token: string, body: { confirmationTokenId: string; expectedCents: number }) => api<PayResult>(`/api/pay/${token}`, { body }),
  finish: (token: string, attemptId: string) => api<PayResult>(`/api/pay/${token}/attempts/${attemptId}/finish`, { method: "POST", body: {} }),
};
