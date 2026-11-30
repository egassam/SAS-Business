import { api } from "./api";

export interface PosSettings {
  taxRateBps: number;
  venmoUsername: string;
  cashtag: string;
}

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  taxable: boolean;
}

export interface SaleSummary {
  count: number;
  totalCents: number;
  taxCents: number;
  tipCents: number;
  refundedCents: number;
  netCents: number;
  byMethod: Record<string, number>;
}

export interface SaleRow {
  id: string;
  receiptNumber: number;
  saleDate: string;
  createdAt: string;
  totalCents: number;
  refundedCents: number;
  methods: string[];
  clientName: string | null;
}

export interface Receipt {
  id: string;
  receiptNumber: number;
  saleDate: string;
  createdAt: string;
  clientName: string | null;
  visitDate: string | null;
  subtotalCents: number;
  discountCents: number;
  taxRateBps: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  changeCents: number;
  refundedCents: number;
  lines: Array<{ kind: string; name: string; unitCents: number; quantity: number; taxable: boolean; discountCents: number }>;
  payments: Array<{ method: string; amountCents: number; tenderedCents: number | null; reference: string }>;
  refunds: Array<{ method: string; amountCents: number; reason: string; date: string }>;
}

export const pos = {
  settings: (b: string) => api<PosSettings>(`/api/businesses/${b}/pos/settings`),
  products: (b: string) => api<{ products: Product[] }>(`/api/businesses/${b}/products`),
  payQr: (b: string, method: "venmo" | "cashapp", cents: number) => api<{ url: string; svg: string }>(`/api/businesses/${b}/pos/pay-qr?method=${method}&cents=${cents}`),
  sales: (b: string, from: string, to: string) => api<{ sales: SaleRow[]; summary: SaleSummary }>(`/api/businesses/${b}/sales?from=${from}&to=${to}`),
  receipt: (b: string, id: string) => api<Receipt>(`/api/businesses/${b}/sales/${id}`),
};
