import type { InvoicePaymentMethod, InvoiceStatus } from "@sas/core";
import { api } from "./api";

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
}

export interface Invoice {
  id: string;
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
  note: string;
  taxRateBps: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  opening: boolean;
  sentAt: string | null;
  voidedDate: string | null;
  lines: Array<Required<InvoiceLine>>;
  payments: Array<{ id: string; date: string; method: InvoicePaymentMethod; amountCents: number; reference: string; removed: boolean }>;
  emails: Array<{ status: "sending" | "sent" | "failed"; at: string }>;
  business: { name: string; phone: string | null; logoUrl: string | null; from: string; howToPay: string; footer: string; emailReady: boolean };
  today: string;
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
}

export interface InvoiceInput {
  clientId: string;
  invoiceDate: string;
  termsDays: number;
  billTo: string;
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
  settings: (id: string) => api<InvoiceSettings>(`${b(id)}/invoice-settings`),
  saveSettings: (id: string, body: { nextNumber: number; termsDays: number; from: string; howToPay: string; footer: string }) => api(`${b(id)}/invoice-settings`, { method: "PUT", body }),
};
