import type { FederalW4, OwnTaxRate, StateW4, PayFrequency, PayKind, PayRates, PayWork, Paycheck, PayrollState } from "@sas/core";
import { api } from "./api";

export interface PayrollSettings {
  legalName: string;
  /** "ssn": a sole owner paying only contractors, with their own Social Security number. */
  taxIdKind: "ein" | "ssn";
  /** The EIN, or a new Social Security number being entered (never sent back from the server). */
  ein: string;
  /** The owner's Social Security number on file, masked. */
  taxIdMasked?: string;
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
  /** States where the business entered its own income tax rate. */
  ownIncomeStates: string[];
}
export interface OwnRates {
  rates: OwnTaxRate[];
  /** Every state, whether the app calculates it, and what it does there. */
  states: { code: string; name: string; ready: boolean; note: string }[];
  /** States the business's current employees work in. */
  workStates: string[];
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

export interface TaxTableCheck {
  label: string;
  official: boolean;
  expectedCents: number;
  gotCents: number | null;
  matches: boolean;
  previousCents: number | null;
}
export interface TaxTable {
  id: string;
  name: string;
  jurisdiction: string;
  year: number;
  revision: number;
  added: string;
  source: string;
  url: string;
  summary: string[];
  changes: string[];
  /** "Illinois 2026" when the state said this year's tables are unchanged. */
  carriedFrom: string | null;
  /** No examples printed in the publication: all worked by hand. */
  closerLook: boolean;
  checks: TaxTableCheck[];
  allMatch: boolean;
  needed: boolean;
  approval: { revision: number; current: boolean; role: string; at: string; byYou: boolean } | null;
}
export interface TaxTableKeep {
  id: string;
  name: string;
  fromId: string;
  fromName: string;
  fromApproved: boolean;
  kept: boolean;
  keptBy: { role: string; at: string; byYou: boolean } | null;
}
export interface TaxTables {
  tables: TaxTable[];
  keep: TaxTableKeep[];
  nextYear: { year: number; names: string[] } | null;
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
  taxTables: (b: string) => api<TaxTables>(`${base(b)}/tax-tables`),
  approveTaxTable: (b: string, id: string, revision: number) => api(`${base(b)}/tax-tables/${id}/approve`, { body: { revision } }),
  keepTaxTable: (b: string, id: string) => api(`${base(b)}/tax-tables/${id}/keep`, { body: {} }),
  ownRates: (b: string) => api<OwnRates>(`${base(b)}/own-rates`),
  addOwnRate: (b: string, r: Omit<OwnTaxRate, "id">) => api<{ id: string }>(`${base(b)}/own-rates`, { body: r }),
  saveOwnRate: (b: string, id: string, r: Omit<OwnTaxRate, "id">) => api(`${base(b)}/own-rates/${id}`, { method: "PUT", body: r }),
  removeOwnRate: (b: string, id: string) => api(`${base(b)}/own-rates/${id}`, { method: "DELETE" }),
};

/** Tables that a business still has to approve (needed, and not approved at their current revision). */
export const tablesToApprove = (t: TaxTables) => t.tables.filter((x) => x.needed && !x.approval?.current);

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
