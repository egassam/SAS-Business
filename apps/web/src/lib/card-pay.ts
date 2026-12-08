import { api, type BrandPalette } from "./api";

/** What the client's phone shows after scanning a checkout QR code: the business and the amount only. */
export interface CardPay {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  amountCents: number;
  status: "open" | "paying" | "paid" | "canceled" | "expired";
  publishableKey: string | null;
}
export type CardPayResult = { status: "paid" } | { status: "action"; clientSecret: string } | { status: "failed"; message: string };

export const cardPay = {
  load: (token: string) => api<CardPay>(`/api/card/${token}`),
  pay: (token: string, confirmationTokenId: string) => api<CardPayResult>(`/api/card/${token}`, { body: { confirmationTokenId } }),
  finish: (token: string) => api<CardPayResult>(`/api/card/${token}/finish`, { method: "POST", body: {} }),
};
