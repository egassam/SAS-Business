import type { PlanLine } from "@sas/core";
import { api } from "./api";

export interface PlanInfo {
  status: "none" | "active" | "past_due" | "canceled" | "comped";
  trialEndsAt: string;
  periodEnd: string | null;
  subscribed: boolean;
  access: { readOnly: boolean; daysLeft: number | null; reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null };
  users: number;
  locations: number;
  price: { lines: PlanLine[]; totalCents: number };
  prices: { baseCents: number; extraUserCents: number; extraLocationCents: number; trialDays: number; graceDays: number; placeholder: boolean };
  /** No SAS Business's Stripe account is connected, so subscribing works. */
  ready: boolean;
}

export interface AdminView {
  stripe: { connected: boolean; publishableKey: string; live: boolean };
  prices: PlanInfo["prices"];
  businesses: Array<{ id: string; name: string; createdAt: string; users: number; monthlyCents: number; status: PlanInfo["status"]; trialEndsAt: string; access: PlanInfo["access"] }>;
}

export const plan = {
  get: (b: string) => api<PlanInfo>(`/api/businesses/${b}/subscription`),
  checkout: (b: string) => api<{ url: string }>(`/api/businesses/${b}/subscription/checkout`, { body: {} }),
  finish: (b: string, sessionId: string) => api(`/api/businesses/${b}/subscription/finish`, { body: { sessionId } }),
  refresh: (b: string) => api(`/api/businesses/${b}/subscription/refresh`, { body: {} }),
  portal: (b: string) => api<{ url: string }>(`/api/businesses/${b}/subscription/portal`, { body: {} }),
  admin: () => api<AdminView>("/api/platform/admin"),
  connect: (publishableKey: string, secretKey: string) => api("/api/platform/stripe", { method: "PUT", body: { publishableKey, secretKey } }),
  disconnect: () => api("/api/platform/stripe", { method: "DELETE" }),
};
