import type { CreditMoneyMethod, DepositKind, EstimateState, EstimateStatus } from "@sas/core";
import { api, type BrandPalette } from "./api";

/** Estimates (owner, 2026-12-24). */
export interface EstimateRow {
  id: string; number: number | null; status: EstimateStatus; clientId: string; clientName: string; estimateDate: string; expiresOn: string; totalCents: number; depositCents: number; depositPaid: boolean;
}
export interface EstimateLineRow { id: string; description: string; quantityHundredths: number; unitCents: number; amountCents: number; taxable: boolean; serviceId: string | null; optional: boolean; chosen: boolean }
export interface Estimate {
  id: string; number: number | null; state: EstimateState; status: EstimateStatus; clientId: string; clientName: string; clientEmail: string; estimateDate: string; expiresOn: string; note: string; workAddress: string;
  lines: EstimateLineRow[]; taxRateBps: number; subtotalCents: number; taxCents: number; totalCents: number; depositKind: DepositKind | null; depositValue: number; depositCents: number;
  deposit: { status: "paying" | "paid" | "refunded"; amountCents: number; byCard: boolean; refundedCents: number | null; onInvoice: boolean } | null;
  sentOn: string | null; sentByEmail: boolean; emailTo: string; remindedOn: string | null; decidedOn: string | null; decidedName: string; decidedByBusiness: boolean; declineNote: string; seen: boolean;
  invoice: { id: string; number: number | null } | null; visit: { date: string; startMinute: number } | null;
  business: { name: string; phone: string | null; phoneVia: string; from: string; footer: string; logoUrl: string | null; emailReady: boolean; takesCards: boolean }; today: string;
}
export interface EstimateInput {
  clientId: string; expiresOn?: string; note: string; workAddress: string; deposit: { kind: DepositKind; value: number } | null;
  lines: Array<{ description: string; quantityHundredths: number; unitCents: number; taxable: boolean; serviceId: string | null; optional: boolean }>;
}
export interface EstimateSettings { validDays: number; remindDays: number; taxRateBps: number; emailReady: boolean; takesCards: boolean }

const at = (b: string) => `/api/businesses/${b}/estimates`;
const post = <T = { ok: true }>(url: string, body: object = {}) => api<T>(url, { body });
export const estimates = {
  list: (b: string, client?: string) => api<{ estimates: EstimateRow[] }>(`${at(b)}${client ? `?client=${client}` : ""}`).then((r) => r.estimates),
  answered: (b: string) => api<{ estimates: EstimateRow[] }>(`${at(b)}?answered=1`).then((r) => r.estimates),
  get: (b: string, id: string) => api<Estimate>(`${at(b)}/${id}`),
  create: (b: string, body: EstimateInput) => post<{ id: string }>(at(b), body),
  update: (b: string, id: string, body: EstimateInput) => api(`${at(b)}/${id}`, { method: "PUT", body }),
  remove: (b: string, id: string) => api(`${at(b)}/${id}`, { method: "DELETE" }),
  copy: (b: string, id: string) => post<{ id: string }>(`${at(b)}/${id}/copy`),
  send: (b: string, id: string, body: { how: "email"; to: string } | { how: "link" }) => post<{ url: string }>(`${at(b)}/${id}/send`, body),
  approve: (b: string, id: string, extras: string[]) => post(`${at(b)}/${id}/approve`, { extras }),
  close: (b: string, id: string) => post(`${at(b)}/${id}/close`),
  seen: (b: string, id: string) => post(`${at(b)}/${id}/seen`),
  booked: (b: string, id: string, appointmentId: string) => post(`${at(b)}/${id}/booked`, { appointmentId }),
  invoice: (b: string, id: string) => post<{ id: string }>(`${at(b)}/${id}/invoice`),
  recordDeposit: (b: string, id: string, method: CreditMoneyMethod) => post(`${at(b)}/${id}/deposit`, { method }),
  refundDeposit: (b: string, id: string) => post<{ refundedCents: number }>(`${at(b)}/${id}/deposit/refund`),
  settings: (b: string) => api<EstimateSettings>(`/api/businesses/${b}/estimate-settings`),
  saveSettings: (b: string, body: { validDays: number; remindDays: number }) => api(`/api/businesses/${b}/estimate-settings`, { method: "PUT", body }),
};

/** What the client sees on their private page. */
export interface ClientEstimate {
  business: string; phone: string; phoneVia: string; from: string; logoUrl: string | null; palette: BrandPalette | null; name: string; status: EstimateStatus; version: number; clientName: string; estimateDate: string; expiresOn: string;
  note: string; workAddress: string; lines: EstimateLineRow[]; taxRateBps: number; depositKind: DepositKind | null; depositValue: number; depositCents: number; depositPaid: boolean; decidedOn: string | null; decidedName: string;
  takesCards: boolean; publishableKey: string | null;
}
export type DepositResult = { status: "paid" } | { status: "action"; depositId: string; clientSecret: string } | { status: "failed"; message: string };
export const clientEstimate = {
  open: (token: string) => post<ClientEstimate>("/api/estimate/open", { token }),
  answer: (body: { token: string; answer: "approve" | "decline"; name: string; version: number; extras?: string[]; expectedCents?: number; note?: string }) => post<ClientEstimate & { emailed: boolean }>("/api/estimate/answer", body),
  payDeposit: (body: { token: string; confirmationTokenId: string; expectedCents: number }) => post<DepositResult>("/api/estimate/deposit", body),
  finishDeposit: (token: string, depositId: string) => post<DepositResult>("/api/estimate/deposit/finish", { token, depositId }),
};
