import { api } from "./api";

export interface PosSettings {
  taxRateBps: number;
  venmoUsername: string;
  cashtag: string;
  noShowFeeCents: number;
  lateCancelFeeCents: number;
  lateCancelHours: number;
}

/** A no-show or late-cancel fee a client still owes. */
export interface OwedFee {
  id: string;
  kind: "no_show" | "late_cancel";
  date: string;
  cents: number;
}

export const feeName = (kind: OwedFee["kind"]) => (kind === "no_show" ? "No-show fee" : "Late-cancel fee");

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
  packagesSoldCents: number;
  packageSessionsUsedCents: number;
  prepaidOwedCents: number;
  giftSoldCents: number;
  giftUsedCents: number;
  giftOutstandingCents: number;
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
  payments: Array<{ method: string; amountCents: number; tenderedCents: number | null; reference: string; packageName: string | null; giftLast4: string | null }>;
  giftCertificates: Array<{ id: string; amountCents: number; recipient: string }>;
  refunds: Array<{ method: string; amountCents: number; reason: string; date: string }>;
}

export const pos = {
  settings: (b: string) => api<PosSettings>(`/api/businesses/${b}/pos/settings`),
  products: (b: string) => api<{ products: Product[] }>(`/api/businesses/${b}/products`),
  payQr: (b: string, method: "venmo" | "cashapp", cents: number) => api<{ url: string; svg: string }>(`/api/businesses/${b}/pos/pay-qr?method=${method}&cents=${cents}`),
  sales: (b: string, from: string, to: string) => api<{ sales: SaleRow[]; summary: SaleSummary }>(`/api/businesses/${b}/sales?from=${from}&to=${to}`),
  receipt: (b: string, id: string) => api<Receipt>(`/api/businesses/${b}/sales/${id}`),
};

export interface PackageType {
  id: string;
  name: string;
  sessions: number;
  priceCents: number;
  serviceIds: string[];
}

export interface ClientPackage {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  sessionsTotal: number;
  sessionsLeft: number;
  priceCents: number;
  valueLeftCents: number;
  nextSessionCents: number;
  serviceIds: string[];
  source: "sale" | "opening";
  createdDate: string;
  closed: boolean;
  refundedCents: number;
  corrections: Array<{ date: string; sessionsBefore: number; sessionsAfter: number; valueBefore: number; valueAfter: number }>;
}

export const packages = {
  types: (b: string) => api<{ packageTypes: PackageType[] }>(`/api/businesses/${b}/package-types`),
  ofClient: (b: string, clientId: string) => api<{ packages: ClientPackage[] }>(`/api/businesses/${b}/clients/${clientId}/packages`),
  outstanding: (b: string) => api<{ totalCents: number; sessionsLeft: number; packages: ClientPackage[] }>(`/api/businesses/${b}/packages/outstanding`),
};

export interface GiftCertificate {
  id: string;
  code: string;
  initialCents: number;
  balanceCents: number;
  recipientName: string;
  recipientEmail: string;
  fromName: string;
  message: string;
  design: string;
  deliverMethod: "print" | "email";
  deliverAt: string | null;
  deliveredAt: string | null;
  createdDate: string;
  voided: boolean;
  receiptNumber: number | null;
}

export const gifts = {
  list: (b: string) => api<{ outstandingCents: number; giftCertificates: GiftCertificate[] }>(`/api/businesses/${b}/gift-certificates`),
  get: (b: string, id: string) => api<GiftCertificate>(`/api/businesses/${b}/gift-certificates/${id}`),
};

export const fees = {
  owed: (businessId: string, clientId: string) => api<{ fees: OwedFee[] }>(`/api/businesses/${businessId}/clients/${clientId}/fees`),
  waive: (businessId: string, outcomeId: string) => api(`/api/businesses/${businessId}/fees/${outcomeId}/waive`, { body: {} }),
};
