import type { ExpenseCategory, ExpenseMethod, ReportDoc, ReportId } from "@sas/core";
import { api } from "./api";

export interface Expense {
  id: string;
  date: string;
  category: ExpenseCategory;
  amountCents: number;
  method: ExpenseMethod;
  vendor: string;
  note: string;
}

export const accounting = {
  report: (b: string, id: ReportId, from: string, to: string) => api<ReportDoc>(`/api/businesses/${b}/reports/${id}?from=${from}&to=${to}`),
  expenses: (b: string, from: string, to: string) => api<{ expenses: Expense[]; totalCents: number }>(`/api/businesses/${b}/expenses?from=${from}&to=${to}`),
};
