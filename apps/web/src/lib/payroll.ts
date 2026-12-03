import type { FederalW4, StateW4, PayFrequency, PayKind, PayRates, PayWork, Paycheck, PayrollState } from "@sas/core";
import { api } from "./api";

export interface PayrollSettings {
  legalName: string;
  ein: string;
  address: string;
  payFrequency: PayFrequency;
  depositSchedule: "monthly" | "semiweekly";
  saved: boolean;
}
export interface StateAccount {
  state: string;
  withholdingAccount: string;
  unemploymentAccount: string;
  suiRateBps: number;
  suiWageBaseCents: number;
}
export interface PayrollPersonSummary {
  id: string;
  name: string;
  kind: PayKind;
  workState: string;
  ready: boolean;
  active: boolean;
  userId: string | null;
  tinLast4: string;
  pay: PayRates;
}
export interface PayRunSummary {
  id: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: "draft" | "approved" | "void";
  grossCents: number;
  netCents: number;
  people: number;
}
export interface PayrollOverview {
  settings: PayrollSettings;
  states: StateAccount[];
  people: PayrollPersonSummary[];
  runs: PayRunSummary[];
  years: number[];
  stateList: PayrollState[];
}
export interface PayrollPerson {
  id?: string;
  kind: PayKind;
  name: string;
  email: string;
  address: string;
  tinMasked?: string;
  workState: string;
  userId: string | null;
  hourlyCents: number;
  salaryCents: number;
  perServiceCents: number;
  commissionBps: number;
  tipsThroughPayroll: boolean;
  w4: FederalW4;
  stateW4: StateW4;
  hireDate: string | null;
  endDate: string | null;
}
export interface PayRunLine {
  personId: string;
  name: string;
  kind: PayKind;
  workState: string;
  rates: PayRates;
  tipsThroughPayroll: boolean;
  work: PayWork;
  check: Paycheck;
}
export interface PayRun {
  id: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  frequency: PayFrequency;
  status: "draft" | "approved" | "void";
  lines: PayRunLine[];
  totals: { grossCents: number; netCents: number; withheldCents: number; employerTaxesCents: number; federalDepositCents: number; futaCents: number; suiCents: number };
  business: string;
}

const base = (b: string) => `/api/businesses/${b}/payroll`;
export const payroll = {
  overview: (b: string) => api<PayrollOverview>(base(b)),
  saveSettings: (b: string, s: Omit<PayrollSettings, "saved">) => api(`${base(b)}/settings`, { method: "PUT", body: s }),
  saveState: (b: string, a: StateAccount) => api(`${base(b)}/states/${a.state}`, { method: "PUT", body: a }),
  person: (b: string, id: string) => api<PayrollPerson>(`${base(b)}/people/${id}`),
  addPerson: (b: string, p: PayrollPerson & { tin: string }) => api<{ id: string }>(`${base(b)}/people`, { body: p }),
  savePerson: (b: string, id: string, p: PayrollPerson & { tin: string }) => api(`${base(b)}/people/${id}`, { method: "PUT", body: p }),
  startRun: (b: string, r: { periodStart: string; periodEnd: string; payDate: string }) => api<{ id: string }>(`${base(b)}/runs`, { body: r }),
  run: (b: string, id: string) => api<PayRun>(`${base(b)}/runs/${id}`),
  saveLine: (b: string, id: string, personId: string, w: PayWork) => api<PayRun>(`${base(b)}/runs/${id}/lines/${personId}`, { method: "PUT", body: w }),
  approve: (b: string, id: string) => api<PayRun>(`${base(b)}/runs/${id}/approve`, { body: {} }),
  void: (b: string, id: string) => api(`${base(b)}/runs/${id}/void`, { body: {} }),
  remove: (b: string, id: string) => api(`${base(b)}/runs/${id}`, { method: "DELETE" }),
};

/** "$25.00/hour · 40% commission" */
export function payText(p: PayRates): string {
  const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const parts = [
    p.hourlyCents ? `${money(p.hourlyCents)}/hour` : "",
    p.salaryCents ? `${money(p.salaryCents)}/year` : "",
    p.perServiceCents ? `${money(p.perServiceCents)} per service` : "",
    p.commissionBps ? `${p.commissionBps / 100}% commission` : "",
  ].filter(Boolean);
  return parts.join(" · ") || "No pay set yet";
}
