import type { AssetCategory, DepreciationMethod, MacrsClass, ScheduleRow } from "@sas/core";
import { api } from "./api";

export interface Asset {
  id: string;
  name: string;
  note: string;
  category: AssetCategory;
  inServiceDate: string;
  costCents: number;
  salvageCents: number;
  method: DepreciationMethod;
  lifeMonths: number;
  macrsClass: MacrsClass;
  bonusBps: number;
  paidAccountId: string | null;
  paidAccount: string;
  disposed: { date: string; proceedsCents: number; accountId: string | null; gainCents: number } | null;
  accumulatedCents: number;
  bookCents: number;
  thisYearCents: number;
  byYear: Array<{ year: number; cents: number }>;
}

export interface AssetInput {
  name: string;
  note: string;
  category: AssetCategory;
  inServiceDate: string;
  costCents: number;
  salvageCents: number;
  method: DepreciationMethod;
  lifeMonths: number;
  macrsClass: MacrsClass;
  bonusBps: number;
  paidAccountId: string | null;
}

export interface Loan {
  id: string;
  name: string;
  startDate: string;
  principalCents: number;
  rateBps: number;
  termMonths: number;
  firstPaymentDate: string;
  paymentCents: number;
  receivedAccountId: string | null;
  receivedAccount: string;
  balanceCents: number;
  interestThisYearCents: number;
  next: { date: string; cents: number } | null;
  payments: Array<{ id: string; date: string; cents: number; extra: boolean; interestCents: number; principalCents: number; account: string; onBankLine: boolean }>;
  schedule: ScheduleRow[];
}

export interface LoanInput {
  name: string;
  startDate: string;
  principalCents: number;
  rateBps: number;
  termMonths: number;
  firstPaymentDate: string;
  paymentCents: number | null;
  receivedAccountId: string | null;
}

const b = (id: string) => `/api/businesses/${id}`;

export const assets = {
  list: (id: string) => api<{ assets: Asset[]; costCents: number; accumulatedCents: number; bookCents: number; thisYearCents: number }>(`${b(id)}/assets`),
  add: (id: string, a: AssetInput) => api<{ id: string }>(`${b(id)}/assets`, { body: a }),
  save: (id: string, assetId: string, a: AssetInput) => api(`${b(id)}/assets/${assetId}`, { method: "PUT", body: a }),
  remove: (id: string, assetId: string) => api(`${b(id)}/assets/${assetId}`, { method: "DELETE" }),
  dispose: (id: string, assetId: string, d: { date: string; proceedsCents: number; accountId: string | null }) => api<{ gainCents: number }>(`${b(id)}/assets/${assetId}/dispose`, { body: d }),
  undispose: (id: string, assetId: string) => api(`${b(id)}/assets/${assetId}/undispose`, { body: {} }),
  loans: (id: string) => api<{ loans: Loan[]; balanceCents: number; interestThisYearCents: number }>(`${b(id)}/loans`),
  addLoan: (id: string, l: LoanInput) => api<{ id: string }>(`${b(id)}/loans`, { body: l }),
  saveLoan: (id: string, loanId: string, l: LoanInput) => api(`${b(id)}/loans/${loanId}`, { method: "PUT", body: l }),
  removeLoan: (id: string, loanId: string) => api(`${b(id)}/loans/${loanId}`, { method: "DELETE" }),
  pay: (id: string, loanId: string, p: { date: string; amountCents: number; accountId: string; extra: boolean }) =>
    api<{ id: string; interestCents: number; principalCents: number }>(`${b(id)}/loans/${loanId}/payments`, { body: p }),
  removePayment: (id: string, loanId: string, paymentId: string) => api(`${b(id)}/loans/${loanId}/payments/${paymentId}`, { method: "DELETE" }),
};
