import { api } from "./api";
import type { BrandPalette } from "./api";

export interface OnlineGiftSettings {
  stripeConnected: boolean;
  publishableKey: string;
  enabled: boolean;
  amountsCents: number[];
  minCents: number | null;
  maxCents: number | null;
  services: boolean;
  feeBps: number;
  pagePath: string | null;
  emailReady: boolean;
}

export interface GiftShop {
  name: string;
  palette: BrandPalette | null;
  brandColor: string | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  today: string;
  /** Years after purchase a certificate expires, or null when it never does. */
  expireYears: number | null;
  amountsCents: number[];
  minCents: number | null;
  maxCents: number | null;
  services: Array<{ id: string; name: string; priceCents: number }>;
  /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
  feeBps: number;
  surchargeNotice: string | null;
  publishableKey: string;
  bookingPath: string | null;
}

export type GiftChoice = { amountCents: number } | { serviceId: string };
export type BuyResult = { status: "paid"; deliveredTo: string; deliverOn: string } | { status: "action"; orderId: string; clientSecret: string } | { status: "failed"; message: string };

export const onlineGifts = {
  settings: (b: string) => api<OnlineGiftSettings>(`/api/businesses/${b}/online-gifts`),
  save: (b: string, body: Omit<OnlineGiftSettings, "stripeConnected" | "publishableKey" | "pagePath" | "emailReady" | "feeBps">) => api(`/api/businesses/${b}/online-gifts`, { method: "PUT", body }),
  connect: (b: string, body: { publishableKey: string; secretKey: string }) => api(`/api/businesses/${b}/stripe`, { method: "PUT", body }),
  disconnect: (b: string) => api(`/api/businesses/${b}/stripe`, { method: "DELETE" }),
  shop: (slug: string) => api<GiftShop>(`/api/gift/${slug}`),
  quote: (slug: string, body: { confirmationTokenId: string; choice: GiftChoice }) =>
    api<{ amountCents: number; feeCents: number; totalCents: number; feeLabel: string }>(`/api/gift/${slug}/quote`, { body }),
  buy: (slug: string, body: object) => api<BuyResult>(`/api/gift/${slug}/buy`, { body }),
  finish: (slug: string, orderId: string) => api<BuyResult>(`/api/gift/${slug}/orders/${orderId}/finish`, { method: "POST", body: {} }),
};
