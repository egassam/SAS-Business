import type { PlanLine, PlanName, PlanTerm, SubscriptionPrices } from "@sas/core";
import { api } from "./api";

/** A price for each period (a month, or a year when paying for the year), and the same a month. */
export interface PlanPrice {
  lines: PlanLine[];
  totalCents: number;
  monthlyCents: number;
  plan: PlanName;
}

export interface PlanInfo {
  status: "none" | "active" | "past_due" | "canceled" | "comped" | "practice";
  trialEndsAt: string;
  periodEnd: string | null;
  subscribed: boolean;
  access: { readOnly: boolean; daysLeft: number | null; reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null };
  users: number;
  locations: number;
  price: PlanPrice;
  /** What each way to pay would cost now, for choosing when subscribing. */
  choices: Record<PlanTerm, PlanPrice>;
  /** Accountants on the team, who join free. */
  freeAccountants: number;
  /** How the business pays now (null until it subscribes). */
  term: PlanTerm | null;
  /** Month to month once the year already paid ends. */
  nextTerm: PlanTerm | null;
  /** When the plan ends after a cancel. */
  cancelAt: string | null;
  /** When the first payment would be, for a plan chosen now. */
  firstPaymentOn: string;
  /** Where No SAS Business answers plan questions. */
  contact: string;
  prices: SubscriptionPrices;
  /** No SAS Business's Stripe account is connected, so subscribing works. */
  ready: boolean;
  /** Sales tax is added on top where it applies (Stripe Tax is set up). */
  salesTax: boolean;
  /** Sales tax is on, but Stripe needs the business's billing address to work it out. */
  taxAddressNeeded: boolean;
}

export interface AdminView {
  /** Where No SAS Business gets notices. */
  contact: string;
  stripe: { connected: boolean; publishableKey: string; live: boolean };
  /** Stripe Tax is set up in No SAS Business's Stripe account, so sales tax is added to subscriptions. */
  salesTax: boolean;
  /** No SAS Business's own business (null until it's made); member: the admin is in it. */
  platformBusiness: { id: string; member: boolean } | null;
  prices: PlanInfo["prices"];
  businesses: Array<{ id: string; name: string; platform: boolean; createdAt: string; users: number; monthlyCents: number; planName: PlanName; status: PlanInfo["status"]; trialEndsAt: string; access: PlanInfo["access"]; term: PlanTerm | null; taxAddressNeeded: boolean }>;
}

export const plan = {
  get: (b: string) => api<PlanInfo>(`/api/businesses/${b}/subscription`),
  checkout: (b: string, term: PlanTerm) => api<{ url: string }>(`/api/businesses/${b}/subscription/checkout`, { body: { term } }),
  finish: (b: string, sessionId: string) => api(`/api/businesses/${b}/subscription/finish`, { body: { sessionId } }),
  refresh: (b: string) => api(`/api/businesses/${b}/subscription/refresh`, { body: {} }),
  switchTerm: (b: string, term: PlanTerm) => api<{ when: "now" | "later"; emailed: boolean }>(`/api/businesses/${b}/subscription/term`, { body: { term } }),
  portal: (b: string) => api<{ url: string }>(`/api/businesses/${b}/subscription/portal`, { body: {} }),
  admin: () => api<AdminView>("/api/platform/admin"),
  connect: (publishableKey: string, secretKey: string) => api("/api/platform/stripe", { method: "PUT", body: { publishableKey, secretKey } }),
  makePlatformBusiness: () => api<{ id: string }>("/api/platform/business", { body: {} }),
  disconnect: () => api("/api/platform/stripe", { method: "DELETE" }),
};
