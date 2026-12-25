import type { PaymentPhoto } from "./payment-photos";
import type { LaterPaidMethod, LaterReason } from "@sas/core";
import { api, apiInBackground } from "./api";

export interface PosSettings {
  taxRateBps: number;
  venmoUsername: string;
  cashtag: string;
  noShowFeeCents: number;
  lateCancelFeeCents: number;
  lateCancelHours: number;
  lateCancelFullPrice?: boolean;
  noShowFullPrice?: boolean;
  cancelPolicyNote?: string;
  stripeConnected?: boolean;
  /** Clients may pay online from a bank account (ACH) or with Cash App Pay (owner, 2026-12-22). */
  achPayments?: boolean;
  cashAppPayments?: boolean;
}

/** A QR code the client scans to pay by card on their own phone (checkout). */
export interface CardRequest {
  id: string;
  amountCents: number;
  /** The credit card surcharge the client paid on top (credit cards only), and its receipt line. */
  feeCents: number;
  feeLabel: string | null;
  status: "open" | "paying" | "paid" | "canceled" | "refunded" | "expired";
  createdAt: string;
  saleId: string | null;
  url?: string;
  svg?: string;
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
  /** Left out of the books here (it's in the business's other books), so not in the totals. */
  leftOut: boolean;
  methods: string[];
  clientName: string | null;
}

export interface Receipt {
  id: string;
  /** Pictures of the payment; null when you may not see them. */
  photos: PaymentPhoto[] | null;
  receiptNumber: number;
  saleDate: string;
  /** Not in the books or reports here: it's in the business's other books. */
  leftOut: boolean;
  createdAt: string;
  clientName: string | null;
  /** Set when you may see the client. */
  clientId: string | null;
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
  /** A gift certificate bought online: refunded in one step through Stripe, or why it can't be. */
  /** Paid by QR code card payment: what can still go back to the card through Stripe. */
  cardRefundableCents: number;
  /** Paid in the client portal: what can still be refunded (owners and admins). */
  portalPayment: { leftFeeCents: number; leftTotalCents: number; feeCents: number; surchargeCents: number } | null;
  onlineOrder: { refunded: boolean; canRefund: boolean; problem: string | null } | null;
  /** Card, charge later: still to charge, or how and when it was paid (with any surcharge paid on the link). */
  laterCharge: { id: string; status: "open" | "paid" | "written_off"; writtenOffOn: string | null; reason: LaterReason; paidMethod: string | null; paidDate: string | null; feeCents: number } | null;
  /** canUndo: written down by hand only, so an owner can undo it if it was a mistake. */
  refunds: Array<{ id: string; method: string; amountCents: number; reason: string; date: string; canUndo: boolean }>;
  /** Rewards this visit earned: loyalty for this client, or referral credit for whoever referred them. */
  rewards: Array<{ kind: "loyalty" | "referral"; cents: number; forThisClient: boolean }>;
}

export const pos = {
  settings: (b: string) => api<PosSettings>(`/api/businesses/${b}/pos/settings`),
  products: (b: string) => api<{ products: Product[] }>(`/api/businesses/${b}/products`),
  cardRequest: (b: string, amountCents: number) => api<CardRequest>(`/api/businesses/${b}/card-requests`, { body: { amountCents } }),
  /** Checked by a timer. */
  cardRequestStatus: (b: string, id: string) => apiInBackground<CardRequest>(`/api/businesses/${b}/card-requests/${id}`),
  cardRequestsUnused: (b: string) => api<{ requests: CardRequest[] }>(`/api/businesses/${b}/card-requests`),
  cancelCardRequest: (b: string, id: string) => api<{ status: CardRequest["status"] }>(`/api/businesses/${b}/card-requests/${id}/cancel`, { method: "POST", body: {} }),
  payQr: (b: string, method: "venmo" | "cashapp", cents: number) => api<{ url: string; svg: string }>(`/api/businesses/${b}/pos/pay-qr?method=${method}&cents=${cents}`),
  sales: (b: string, from: string, to: string) => api<{ sales: SaleRow[]; summary: SaleSummary }>(`/api/businesses/${b}/sales?from=${from}&to=${to}`),
  receipt: (b: string, id: string) => api<Receipt>(`/api/businesses/${b}/sales/${id}`),
};

/** A card to charge later (owner, 2026-12-20): a sale finished while card payments were down. */
export interface LaterCharge {
  id: string;
  saleId: string;
  receiptNumber: number;
  saleDate: string;
  amountCents: number;
  reason: LaterReason;
  clientId: string | null;
  clientName: string | null;
  hasEmail: boolean;
  takenBy: string;
  emailedAt: string | null;
  paying: boolean;
}

export const laterCharges = {
  summary: (b: string) => api<{ count: number; cents: number }>(`/api/businesses/${b}/later-charges/summary`),
  list: (b: string, clientId?: string) => api<{ charges: LaterCharge[] }>(`/api/businesses/${b}/later-charges${clientId ? `?clientId=${clientId}` : ""}`),
  link: (b: string, id: string) => api<{ url: string }>(`/api/businesses/${b}/later-charges/${id}/link`, { method: "POST", body: {} }),
  email: (b: string, id: string) => api<{ ok: true }>(`/api/businesses/${b}/later-charges/${id}/email`, { method: "POST", body: {} }),
  writeOff: (b: string, id: string, undo = false) => api<{ ok: true }>(`/api/businesses/${b}/later-charges/${id}/write-off`, { method: "POST", body: { undo } }),
  paid: (b: string, id: string, method: LaterPaidMethod, reference?: string) =>
    api<{ ok: true }>(`/api/businesses/${b}/later-charges/${id}/paid`, { method: "POST", body: { method, ...(reference ? { reference } : {}) } }),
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
  /** Only on a single certificate (not in the list). */
  headline: string;
  goodFor: string;
  design: string;
  deliverMethod: "print" | "email";
  deliverAt: string | null;
  deliveredAt: string | null;
  createdDate: string;
  voided: boolean;
  /** Its last day (YYYY-MM-DD), or null when it never expires. */
  expiresOn: string | null;
  expired: boolean;
  /** What was left on it when it expired (kept by the business). */
  expiredCents: number;
  receiptNumber: number | null;
  saleId: string | null;
  /** What the void said was given back. */
  voidRefundCents: number;
  voidMethod: string | null;
  /** Its receipt was already refunded, so voiding it gives no money back again. */
  saleRefunded: boolean;
  /** Bought online and not refunded yet: the money goes back with Refund this order. */
  boughtOnline: boolean;
}

/** Expiration for certificates sold now: the owner's choice (null follows the state's suggestion, 0 never) and what it comes to. */
export interface GiftExpiry {
  state: string | null;
  choice: number | null;
  expireYears: number | null;
  stateYears: number | null;
  law: string;
  warning: string | null;
  today: string;
}

export const gifts = {
  list: (b: string) => api<{ outstandingCents: number; giftCertificates: GiftCertificate[] }>(`/api/businesses/${b}/gift-certificates`),
  get: (b: string, id: string) => api<GiftCertificate>(`/api/businesses/${b}/gift-certificates/${id}`),
  expiry: (b: string) => api<GiftExpiry>(`/api/businesses/${b}/gift-expiry`),
  setExpiry: (b: string, choice: number | null) => api<GiftExpiry>(`/api/businesses/${b}/gift-expiry`, { method: "PUT", body: { choice } }),
};

export const fees = {
  owed: (businessId: string, clientId: string) => api<{ fees: OwedFee[] }>(`/api/businesses/${businessId}/clients/${clientId}/fees`),
  waive: (businessId: string, outcomeId: string) => api(`/api/businesses/${businessId}/fees/${outcomeId}/waive`, { body: {} }),
};

export interface ClientPriceItem {
  kind: "service" | "package";
  itemId: string;
  name: string;
  standardCents: number;
  /** This client's own price, or null for the usual price. */
  priceCents: number | null;
}

/** A client's own prices for services and packages. */
export const clientPrices = {
  get: (businessId: string, clientId: string) => api<{ items: ClientPriceItem[]; canChange: boolean }>(`/api/businesses/${businessId}/clients/${clientId}/prices`),
  save: (businessId: string, clientId: string, prices: Array<{ kind: "service" | "package"; itemId: string; priceCents: number }>) =>
    api(`/api/businesses/${businessId}/clients/${clientId}/prices`, { method: "PUT", body: { prices } }),
  /** "service:<id>" or "package:<id>" -> this client's price. */
  map: async (businessId: string, clientId: string): Promise<Map<string, number>> => {
    const r = await clientPrices.get(businessId, clientId);
    return new Map(r.items.filter((i) => i.priceCents !== null).map((i) => [`${i.kind}:${i.itemId}`, i.priceCents!]));
  },
};

export interface CreditEntry {
  id: string;
  date: string;
  kind: "opening" | "received" | "used" | "returned" | "paid_back" | "adjusted";
  amountCents: number;
  method: string | null;
  note: string;
  saleId: string | null;
  receiptNumber: number | null;
  invoiceId: string | null;
  invoiceNumber: number | null;
}

/** Account credit: money a client has on account to spend later. */
export const credit = {
  get: (businessId: string, clientId: string) =>
    api<{ balanceCents: number; canTakeMoney: boolean; canCorrect: boolean; entries: CreditEntry[] }>(`/api/businesses/${businessId}/clients/${clientId}/credit`),
  add: (
    businessId: string,
    clientId: string,
    body: { kind: "received" | "paid_back"; amountCents: number; method: string; note: string } | { kind: "adjusted"; amountCents: number; note: string },
  ) => api<{ id: string }>(`/api/businesses/${businessId}/clients/${clientId}/credit`, { body }),
  import: (businessId: string, body: { asOf: string; entries: Array<{ clientId: string; amountCents: number }> }) =>
    api<{ imported: number; skipped: string[]; totalCents: number }>(`/api/businesses/${businessId}/credits/import`, { body }),
};

/** What a client has on account (credit) and owes (unpaid invoices and fees). */
export interface ClientBalance {
  clientId: string;
  creditCents: number;
  owedCents: number;
  invoicesOwedCents: number;
  openInvoices: number;
  feesOwedCents: number;
  openFees: number;
  /** Cards to charge later. */
  laterOwedCents: number;
  openLater: number;
}

/** Tells balance views on screen to load again (after credit or a fee changes). */
export const BALANCES_CHANGED = "sas:balances-changed";
export const balancesChanged = () => window.dispatchEvent(new Event(BALANCES_CHANGED));

export const balances = {
  /** Every client with credit or something owed. */
  list: (businessId: string) => api<{ balances: ClientBalance[] }>(`/api/businesses/${businessId}/client-balances`),
  one: (businessId: string, clientId: string) => api<{ balances: ClientBalance[] }>(`/api/businesses/${businessId}/client-balances?clientId=${encodeURIComponent(clientId)}`),
  importOwed: (businessId: string, body: { asOf: string; entries: Array<{ clientId: string; amountCents: number }> }) =>
    api<{ imported: number; skipped: string[]; totalCents: number }>(`/api/businesses/${businessId}/balances/import-owed`, { body }),
};
