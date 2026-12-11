import { api, type BrandPalette } from "./api";

/** What the client's phone shows after scanning a checkout QR code: the business and the amount only. */
export interface CardPay {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  amountCents: number;
  /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
  feeBps: number;
  surchargeNotice: string | null;
  status: "open" | "paying" | "paid" | "canceled" | "expired";
  publishableKey: string | null;
}
export interface CardQuote {
  amountCents: number;
  feeCents: number;
  totalCents: number;
  feeLabel: string;
}
export type CardPayResult = { status: "paid" } | { status: "action"; clientSecret: string } | { status: "failed"; message: string };

export const cardPay = {
  load: (token: string) => api<CardPay>(`/api/card/${token}`),
  quote: (token: string, confirmationTokenId: string) => api<CardQuote>(`/api/card/${token}/quote`, { body: { confirmationTokenId } }),
  pay: (token: string, confirmationTokenId: string, expectedTotalCents: number) => api<CardPayResult>(`/api/card/${token}`, { body: { confirmationTokenId, expectedTotalCents } }),
  finish: (token: string) => api<CardPayResult>(`/api/card/${token}/finish`, { method: "POST", body: {} }),
};
