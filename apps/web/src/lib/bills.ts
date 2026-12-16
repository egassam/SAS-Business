import type { AgingBucket } from "@sas/core";
import { api } from "./api";

export interface Vendor {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  is1099: boolean;
  tinLast4: string | null;
  archived: boolean;
}

export type BillState = "paid" | "overdue" | "due_soon" | "open";

export interface Bill {
  id: string;
  vendorId: string;
  vendor: string;
  date: string;
  dueDate: string;
  number: string;
  memo: string;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  state: BillState;
  repeating: boolean;
  lines: Array<{ category: string; cents: number }>;
  payments: Array<{ id: string; date: string; cents: number; account: string; onBankLine: boolean }>;
  files: Array<{ id: string; mime: string }>;
}

export interface BillInput {
  vendorId: string;
  date: string;
  dueDate: string;
  number: string;
  memo: string;
  lines: Array<{ category: string; cents: number }>;
  repeat?: "weekly" | "monthly" | "yearly" | null;
}

export interface VendorInput {
  name: string;
  email: string;
  phone: string;
  address: string;
  is1099: boolean;
  tin?: string | null;
}

export interface AgingReport {
  asOf: string;
  rows: Array<{ vendorId: string | null; vendor: string; buckets: Record<AgingBucket, number>; totalCents: number }>;
  totals: Record<AgingBucket, number>;
  totalCents: number;
}

export interface Form1099Report {
  year: number;
  thresholdCents: number;
  vendors: Array<{ id: string; name: string; tinLast4: string | null; totalCents: number; byCardCents: number; needs1099: boolean; missingTin: boolean }>;
}

const b = (id: string) => `/api/businesses/${id}`;

export const bills = {
  vendors: (id: string) => api<{ vendors: Vendor[] }>(`${b(id)}/vendors`),
  addVendor: (id: string, v: VendorInput) => api<{ id: string }>(`${b(id)}/vendors`, { body: v }),
  saveVendor: (id: string, vendorId: string, v: VendorInput) => api(`${b(id)}/vendors/${vendorId}`, { method: "PUT", body: v }),
  archiveVendor: (id: string, vendorId: string, archived: boolean) => api(`${b(id)}/vendors/${vendorId}/archive`, { body: { archived } }),
  vendorTin: (id: string, vendorId: string) => api<{ tin: string | null; ein: string | null }>(`${b(id)}/vendors/${vendorId}/tin`),
  report1099: (id: string, year: number) => api<Form1099Report>(`${b(id)}/vendors/1099?year=${year}`),
  list: (id: string, show: "unpaid" | "all") => api<{ bills: Bill[]; unpaidCents: number; overdueCents: number; dueSoonCents: number }>(`${b(id)}/bills?show=${show}`),
  summary: (id: string) => api<{ overdue: { count: number; cents: number }; dueSoon: { count: number; cents: number } }>(`${b(id)}/bills/summary`),
  add: (id: string, bill: BillInput) => api<{ id: string }>(`${b(id)}/bills`, { body: bill }),
  save: (id: string, billId: string, bill: BillInput) => api(`${b(id)}/bills/${billId}`, { method: "PUT", body: bill }),
  remove: (id: string, billId: string) => api(`${b(id)}/bills/${billId}`, { method: "DELETE" }),
  pay: (id: string, billId: string, p: { date: string; amountCents: number; accountId: string }) => api<{ id: string }>(`${b(id)}/bills/${billId}/payments`, { body: p }),
  removePayment: (id: string, billId: string, paymentId: string) => api(`${b(id)}/bills/${billId}/payments/${paymentId}`, { method: "DELETE" }),
  addFile: (id: string, billId: string, dataBase64: string) => api<{ id: string; mime: string }>(`${b(id)}/bills/${billId}/files`, { body: { dataBase64 } }),
  removeFile: (id: string, billId: string, fileId: string) => api(`${b(id)}/bills/${billId}/files/${fileId}`, { method: "DELETE" }),
  fileUrl: (id: string, billId: string, fileId: string) => `${b(id)}/bills/${billId}/files/${fileId}`,
  repeats: (id: string) => api<{ repeats: Array<{ id: string; frequency: string; startDate: string; dueDays: number; vendor: string; totalCents: number }> }>(`${b(id)}/bill-repeats`),
  stopRepeat: (id: string, repeatId: string) => api(`${b(id)}/bill-repeats/${repeatId}/stop`, { body: {} }),
  aging: (id: string, asOf: string) => api<AgingReport>(`${b(id)}/bills/aging?asOf=${asOf}`),
};
