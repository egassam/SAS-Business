import type { AdCopy, AdNumbers, AdWarning } from "@sas/core";
import { api } from "./api";

export interface AdSummary {
  id: string;
  name: string;
  goal: string;
  code: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  numbers: AdNumbers;
}

export interface AdInput {
  name: string;
  goal: string;
  designId: string | null;
  landing: "booking" | "page";
  copy: AdCopy;
  area: string;
  radiusMiles: number | null;
  dailyBudgetCents: number;
  startDate: string | null;
  endDate: string | null;
  status: string;
}

export interface AdSpend {
  id: string;
  date: string;
  place: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  inExpenses: boolean;
}

export interface Ad extends AdInput {
  id: string;
  code: string;
  warnings: AdWarning[];
  numbers: AdNumbers;
  spend: AdSpend[];
  bookingPath: string | null;
  pagePath: string | null;
}

const base = (b: string) => `/api/businesses/${b}/ads`;
export const ads = {
  list: (b: string) => api<{ ads: AdSummary[]; totals: AdNumbers; bookingPath: string | null; pagePath: string | null }>(base(b)),
  get: (b: string, id: string) => api<Ad>(`${base(b)}/${id}`),
  create: (b: string, a: AdInput) => api<{ id: string }>(base(b), { body: a }),
  save: (b: string, id: string, a: AdInput) => api(`${base(b)}/${id}`, { method: "PUT", body: a }),
  remove: (b: string, id: string) => api(`${base(b)}/${id}`, { method: "DELETE" }),
  addSpend: (b: string, id: string, s: { date: string; place: string; spendCents: number; impressions: number; clicks: number; addExpense: boolean }) =>
    api<{ id: string; addedToExpenses: boolean }>(`${base(b)}/${id}/spend`, { body: s }),
  removeSpend: (b: string, id: string, spendId: string) => api(`${base(b)}/${id}/spend/${spendId}`, { method: "DELETE" }),
};

/** The ad's link, on this install's own address. */
export function adUrl(a: { code: string; landing: string; bookingPath: string | null; pagePath: string | null }): string | null {
  const path = a.landing === "page" ? (a.pagePath ?? a.bookingPath) : (a.bookingPath ?? a.pagePath);
  return path ? `${window.location.origin}${path}?ad=${a.code}` : null;
}

/** True when this copy of the app runs on a computer at home or work (not online), so its links don't work for the public. */
export function isPrivateAddress(hostname = window.location.hostname): boolean {
  // Includes Tailscale (100.64.0.0/10 and *.ts.net), which reaches a home computer from your own phones only.
  return (
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[?::1\]?$)/.test(hostname) ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".ts.net")
  );
}
