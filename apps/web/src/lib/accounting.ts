import type { ExpenseCategory, ExpenseFrequency, ExpenseMethod, ReportDoc, ReportId } from "@sas/core";
import { api } from "./api";

export interface Expense {
  id: string;
  date: string;
  category: ExpenseCategory;
  amountCents: number;
  method: ExpenseMethod;
  vendor: string;
  /** A vendor from the Vendors list (for 1099 totals). */
  vendorId: string | null;
  note: string;
  /** Added by a repeating expense. */
  repeating: boolean;
  /** Left out of the books here (it's in the business's other books), so not in the total. */
  leftOut: boolean;
  receipts: Array<{ id: string; mime: string }>;
}

export interface ExpenseRepeat {
  id: string;
  frequency: ExpenseFrequency;
  startDate: string;
  endDate: string | null;
  stopped: boolean;
  summary: string;
  nextDate: string | null;
  category: ExpenseCategory;
  amountCents: number;
  method: ExpenseMethod;
  vendor: string;
  note: string;
}

export interface Trip {
  id: string;
  date: string;
  milesTenths: number;
  rateTenthCents: number;
  deductionCents: number;
  purpose: string;
}

const b = (businessId: string) => `/api/businesses/${businessId}`;

/** A file as base64 (without the "data:...;base64," start), for uploading. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });
}

export const accounting = {
  report: (id: string, report: ReportId, from: string, to: string) => api<ReportDoc>(`${b(id)}/reports/${report}?from=${from}&to=${to}`),
  expenses: (id: string, from: string, to: string) => api<{ expenses: Expense[]; totalCents: number }>(`${b(id)}/expenses?from=${from}&to=${to}`),
  repeats: (id: string) => api<{ repeats: ExpenseRepeat[] }>(`${b(id)}/expense-repeats`),
  addRepeat: (id: string, body: { frequency: ExpenseFrequency; startDate: string; category: ExpenseCategory; amountCents: number; method: ExpenseMethod; vendor: string; note: string }) =>
    api<{ id: string; added: number; summary: string }>(`${b(id)}/expense-repeats`, { body }),
  changeRepeat: (id: string, repeatId: string, body: { category: ExpenseCategory; amountCents: number; method: ExpenseMethod; vendor: string; note: string }) =>
    api(`${b(id)}/expense-repeats/${repeatId}`, { method: "PUT", body }),
  stopRepeat: (id: string, repeatId: string) => api(`${b(id)}/expense-repeats/${repeatId}/stop`, { body: {} }),
  addReceipt: (id: string, expenseId: string, dataBase64: string) => api<{ id: string; mime: string }>(`${b(id)}/expenses/${expenseId}/receipts`, { body: { dataBase64 } }),
  removeReceipt: (id: string, expenseId: string, receiptId: string) => api(`${b(id)}/expenses/${expenseId}/receipts/${receiptId}`, { method: "DELETE" }),
  receiptUrl: (id: string, expenseId: string, receiptId: string) => `${b(id)}/expenses/${expenseId}/receipts/${receiptId}`,
  mileageRate: (id: string) => api<{ rateTenthCents: number }>(`${b(id)}/mileage/settings`),
  setMileageRate: (id: string, rateTenthCents: number) => api(`${b(id)}/mileage/settings`, { method: "PUT", body: { rateTenthCents } }),
  trips: (id: string, from: string, to: string) => api<{ trips: Trip[]; milesTenths: number; deductionCents: number }>(`${b(id)}/mileage?from=${from}&to=${to}`),
  addTrip: (id: string, body: { date: string; milesTenths: number; purpose: string }) => api<{ id: string }>(`${b(id)}/mileage`, { body }),
  changeTrip: (id: string, tripId: string, body: { date: string; milesTenths: number; purpose: string }) => api(`${b(id)}/mileage/${tripId}`, { method: "PUT", body }),
  removeTrip: (id: string, tripId: string) => api(`${b(id)}/mileage/${tripId}`, { method: "DELETE" }),
};
