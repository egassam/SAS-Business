import type { NexusLevel, SoftwareInterval, SoftwareMonth } from "@sas/core";
import { api } from "./api";

export interface SoftwareOverview {
  connected: boolean;
  testMode: boolean;
  canConnect: boolean;
  syncedAt: string | null;
  syncError: string | null;
  historyDone: boolean;
  basis: "cash" | "accrual";
  today: string;
  now: { mrrCents: number; arrCents: number; subscribers: number; trialing: number; pastDue: number; failedInvoices: number };
  thisMonth: { incomeCents: number; refundsCents: number; feesCents: number; taxCents: number; paidAheadCents: number };
  months: SoftwareMonth[];
}
export interface SoftwareCustomer {
  id: string;
  name: string;
  email: string;
  state: string | null;
  country: string | null;
  since: string;
  deletedInStripe: boolean;
  subscription: {
    id: string; plan: string; status: string; amountCents: number; interval: SoftwareInterval; intervalCount: number; monthlyCents: number;
    trialEnd: string | null; endedOn: string | null; cancelAtPeriodEnd: boolean; periodEnd: string | null;
  } | null;
  subscriptions: number;
  paidCents: number;
  payments: number;
  lastPaid: string | null;
  failedPayments: number;
}
export interface SoftwareStates {
  homeState: string | null;
  year: string;
  unknownState: number;
  states: Array<{ code: string; name: string; yearCents: number; yearSales: number; last12Cents: number; last12Sales: number; threshold: string; level: NexusLevel; percent: number }>;
}
export type SoftwareReport = "overview" | "customers" | "states";

const b = (id: string) => `/api/businesses/${id}/software`;
export const software = {
  overview: (id: string) => api<SoftwareOverview>(b(id)),
  customers: (id: string) => api<{ customers: SoftwareCustomer[] }>(`${b(id)}/customers`),
  states: (id: string) => api<SoftwareStates>(`${b(id)}/states`),
  sync: (id: string) => api<{ customers: number; subscriptions: number; invoices: number; balance: number }>(`${b(id)}/sync`, { method: "POST" }),
  exported: (id: string, report: SoftwareReport, rows: number) => api<{ ok: true }>(`${b(id)}/exported`, { body: { report, rows } }),
};
