import type { AgingBucket, InvoicePaymentMethod, InvoiceRepeat, InvoiceRepeatMode, InvoiceStatus } from "@sas/core";
import { api } from "./api";
import type { PaymentPhoto } from "./payment-photos";

export interface InvoiceRow {
  id: string;
  number: number | null;
  clientId: string;
  clientName: string;
  invoiceDate: string;
  dueDate: string;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  /** A balance carried over from QuickBooks (not income here). */
  opening: boolean;
  status: InvoiceStatus;
  daysOverdue: number;
}

export interface InvoiceList {
  today: string;
  summary: { openCents: number; openCount: number; overdueCents: number; overdueCount: number; draftCount: number };
  invoices: InvoiceRow[];
}

export interface InvoiceLine {
  serviceDate: string | null;
  serviceId: string | null;
  description: string;
  quantityHundredths: number;
  unitCents: number;
  amountCents?: number;
  taxable: boolean;
  /** Only for the business; never printed or emailed. */
  privateNote?: string;
  /** The visit this line bills (monthly billing), or the no-show or late-cancel fee. */
  appointmentId?: string | null;
  visitDate?: string | null;
  visitOutcomeId?: string | null;
}

export interface Invoice {
  id: string;
  /** The estimate it was made from, and the deposit paid on that. */
  estimate: { id: string; number: number | null; depositCents: number } | null;
  state: "draft" | "sent" | "void";
  status: InvoiceStatus;
  number: number | null;
  clientId: string;
  clientName: string;
  clientEmail: string;
  invoiceDate: string;
  termsDays: number;
  dueDate: string;
  daysOverdue: number;
  billTo: string;
  /** Where the work is done, as printed. */
  workAddress: string;
  note: string;
  taxRateBps: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  /** A bank payment (ACH) sent online and still clearing. */
  bankPendingCents?: number;
  opening: boolean;
  sentAt: string | null;
  voidedDate: string | null;
  lines: Array<Required<InvoiceLine>>;
  payments: Array<{ id: string; date: string; method: InvoicePaymentMethod; amountCents: number; /** Credit card surcharge paid on top (not part of the invoice). */ feeCents?: number; reference: string; removed: boolean; /** Pictures of the payment, for the business only. */ photos: PaymentPhoto[]; /** For a payment made online: card, us_bank_account or cashapp. */ onlineType?: string | null }>;
  emails: Array<{ kind: "invoice" | "reminder"; status: "sending" | "sent" | "failed"; at: string }>;
  /** Where it was emailed; reminders go here. */
  emailTo: string;
  sentByEmail: boolean;
  remindersOff: boolean;
  /** The business's automatic reminder steps, in days past due (empty: off). */
  reminderDays: number[];
  madeBySchedule: boolean;
  repeat: InvoiceRepeatSettings | null;
  business: { name: string; phone: string | null; phoneVia?: string; logoUrl: string | null; from: string; howToPay: string; footer: string; emailReady: boolean };
  today: string;
}

export interface InvoiceRepeatSettings {
  every: InvoiceRepeat;
  nextDate: string;
  mode: InvoiceRepeatMode;
  emailTo: string;
  active: boolean;
  lastError: string | null;
}

export interface RepeatRow extends Omit<InvoiceRepeatSettings, "emailTo"> {
  invoiceId: string;
  clientId: string;
  clientName: string;
  totalCents: number;
}

export interface Aging {
  today: string;
  rows: Array<{ clientId: string; clientName: string; buckets: Record<AgingBucket, number>; totalCents: number; invoiceCount: number; oldestDaysPastDue: number }>;
  totals: Record<AgingBucket, number>;
  totalCents: number;
}

export interface InvoiceSettings {
  nextNumber: number;
  lowestNextNumber: number;
  termsDays: number;
  from: string;
  howToPay: string;
  footer: string;
  taxRateBps: number;
  emailReady: boolean;
  reminderDays: number[];
  cardPayments: boolean;
  stripeConnected: boolean;
}

export interface InvoiceInput {
  clientId: string;
  invoiceDate: string;
  termsDays: number;
  billTo: string;
  workAddress?: string;
  note: string;
  lines: InvoiceLine[];
}

const b = (id: string) => `/api/businesses/${id}`;

export const invoices = {
  list: (id: string, show: string, client?: string) => api<InvoiceList>(`${b(id)}/invoices?show=${show}${client ? `&client=${client}` : ""}`),
  get: (id: string, invoiceId: string) => api<Invoice>(`${b(id)}/invoices/${invoiceId}`),
  create: (id: string, body: InvoiceInput) => api<{ id: string }>(`${b(id)}/invoices`, { body }),
  update: (id: string, invoiceId: string, body: InvoiceInput) => api(`${b(id)}/invoices/${invoiceId}`, { method: "PUT", body }),
  remove: (id: string, invoiceId: string) => api(`${b(id)}/invoices/${invoiceId}`, { method: "DELETE" }),
  copy: (id: string, invoiceId: string) => api<{ id: string }>(`${b(id)}/invoices/${invoiceId}/copy`, { method: "POST" }),
  send: (id: string, invoiceId: string, body: { how: "email"; to: string } | { how: "mark" }) => api<{ ok: true; number: number }>(`${b(id)}/invoices/${invoiceId}/send`, { body }),
  void: (id: string, invoiceId: string) => api(`${b(id)}/invoices/${invoiceId}/void`, { method: "POST" }),
  pay: (id: string, invoiceId: string, body: { paidDate: string; amountCents: number; method: InvoicePaymentMethod; reference: string }) =>
    api<{ id: string }>(`${b(id)}/invoices/${invoiceId}/payments`, { body }),
  removePayment: (id: string, invoiceId: string, paymentId: string) => api(`${b(id)}/invoices/${invoiceId}/payments/${paymentId}`, { method: "DELETE" }),
  /** The client's "Pay by card" link (null when card payments are off or nothing is owed). */
  payLink: (id: string, invoiceId: string) => api<{ url: string | null }>(`${b(id)}/invoices/${invoiceId}/pay-link`),
  /** Gives a card payment made online back through Stripe (owners and admins). */
  refundCard: (id: string, invoiceId: string, paymentId: string) => api<{ refundedCents: number }>(`${b(id)}/invoices/${invoiceId}/payments/${paymentId}/refund`, { body: {} }),
  settings: (id: string) => api<InvoiceSettings>(`${b(id)}/invoice-settings`),
  saveSettings: (id: string, body: { nextNumber: number; termsDays: number; from: string; howToPay: string; footer: string; reminderDays?: number[]; cardPayments?: boolean }) =>
    api(`${b(id)}/invoice-settings`, { method: "PUT", body }),
  remind: (id: string, invoiceId: string, to: string) => api(`${b(id)}/invoices/${invoiceId}/remind`, { body: { to } }),
  setReminders: (id: string, invoiceId: string, off: boolean) => api(`${b(id)}/invoices/${invoiceId}/reminders`, { method: "PUT", body: { off } }),
  setRepeat: (id: string, invoiceId: string, body: { every: InvoiceRepeat; startDate: string; mode: InvoiceRepeatMode; emailTo: string; active?: boolean }) =>
    api(`${b(id)}/invoices/${invoiceId}/repeat`, { method: "PUT", body }),
  stopRepeat: (id: string, invoiceId: string) => api(`${b(id)}/invoices/${invoiceId}/repeat`, { method: "DELETE" }),
  repeats: (id: string) => api<{ repeats: RepeatRow[] }>(`${b(id)}/invoice-repeats`),
  aging: (id: string) => api<Aging>(`${b(id)}/invoices/aging`),
};

/** A client billed once a month by invoice instead of at each visit. */
export interface MonthlyBilling {
  on: boolean;
  /** The first visit date billed this way. */
  since: string | null;
  waitingVisits: number;
  waitingFees: number;
  /** Before tax. */
  waitingCents: number;
  /** When the next month's draft is made (the 1st). */
  nextDraftDate: string;
  /** Drafts with visits on them, waiting to be sent. */
  drafts: Array<{ id: string; totalCents: number; billingMonth: string | null }>;
  today: string;
}

export const monthlyBilling = {
  get: (id: string, clientId: string) => api<MonthlyBilling>(`${b(id)}/clients/${clientId}/monthly-billing`),
  set: (id: string, clientId: string, body: { on: boolean; since?: string }) => api<MonthlyBilling>(`${b(id)}/clients/${clientId}/monthly-billing`, { method: "PUT", body }),
  invoiceNow: (id: string, clientId: string) => api<{ id: string }>(`${b(id)}/clients/${clientId}/monthly-billing/invoice`, { method: "POST" }),
};
