import type { EntityType, EstFilingStatus, EstTaxMethod, QuarterPlan } from "@sas/core";
import { api } from "./api";

export interface EstTaxPerson {
  status: EstFilingStatus;
  otherIncome: number;
  otherDeductions: number;
  lastYearTax: number | null;
  lastYearIncome: number;
  withholding: number;
}

export interface EstTaxPersonResult {
  idx: number;
  name: string;
  shareBps: number;
  choices: EstTaxPerson;
  businessIncome: number;
  seTax: number;
  incomeTax: number;
  projectedTax: number;
  safeHarborTax: number | null;
  annual: number;
  usedMethod: EstTaxMethod;
  stateAnnual: number;
  federal: QuarterPlan[];
  state: QuarterPlan[];
}

export interface EstTaxPayment {
  id: string;
  quarter: number;
  ownerIdx: number;
  kind: "federal" | "state";
  paidOn: string;
  amountCents: number;
}

export interface EstTaxSummary {
  year: number;
  today: string;
  entityType: EntityType;
  basis: "cash" | "accrual";
  tableYear: number;
  tableExact: boolean;
  tableSource: string;
  settings: { saved: boolean; method: EstTaxMethod; stateRateBps: number };
  profitSoFar: number;
  through: string;
  projectedProfit: number;
  days: number;
  daysInYear: number;
  dues: string[];
  needsOwners: boolean;
  people: EstTaxPersonResult[];
  payments: EstTaxPayment[];
}

export interface EstTaxDue {
  year: number;
  quarter: number;
  due: string;
  federalCents: number;
  stateCents: number;
  late: boolean;
}

const b = (id: string) => `/api/businesses/${id}`;

export const estTax = {
  summary: (businessId: string, year: number) => api<EstTaxSummary>(`${b(businessId)}/estimated-tax/${year}`),
  save: (businessId: string, year: number, body: { method: EstTaxMethod; stateRateBps: number; people: Array<{ idx: number } & EstTaxPerson> }) =>
    api<EstTaxSummary>(`${b(businessId)}/estimated-tax/${year}`, { method: "PUT", body }),
  addPayment: (businessId: string, year: number, body: { quarter: number; ownerIdx: number; kind: "federal" | "state"; paidOn: string; amountCents: number }) =>
    api<{ id: string }>(`${b(businessId)}/estimated-tax/${year}/payments`, { body }),
  removePayment: (businessId: string, year: number, id: string) => api(`${b(businessId)}/estimated-tax/${year}/payments/${id}`, { method: "DELETE" }),
  due: (businessId: string) => api<{ due: EstTaxDue | null }>(`${b(businessId)}/estimated-tax-due`),
};
