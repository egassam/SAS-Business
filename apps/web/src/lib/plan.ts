import type { PlanLine, PlanTerm, SubscriptionPrices } from "@sas/core";
import { api } from "./api";

export interface PlanInfo {
  status: "none" | "active" | "past_due" | "canceled" | "comped" | "practice";
  trialEndsAt: string;
  periodEnd: string | null;
  subscribed: boolean;
  access: { readOnly: boolean; daysLeft: number | null; reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null };
  users: number;
  locations: number;
  price: { lines: PlanLine[]; totalCents: number };
  /** What each way to pay would cost now, for choosing when subscribing. */
  choices: Record<PlanTerm, { lines: PlanLine[]; totalCents: number }>;
  /** How the business pays now (null until it subscribes). */
  term: PlanTerm | null;
  /** When the first-year price and its 1-year commitment end. */
  introEndsAt: string | null;
  /** The first-year price can still be chosen (once per business). */
  introAvailable: boolean;
  /** When the plan ends after a cancel. */
  cancelAt: string | null;
  /** For the first-year price chosen now: the first payment and the end of the 1-year commitment. */
  introPreview: { firstPaymentOn: string; endsOn: string };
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
  stripe: { connected: boolean; publishableKey: string; live: boolean };
  /** Stripe Tax is set up in No SAS Business's Stripe account, so sales tax is added to subscriptions. */
  salesTax: boolean;
  /** No SAS Business's own business (null until it's made); member: the admin is in it. */
  platformBusiness: { id: string; member: boolean } | null;
  prices: PlanInfo["prices"];
  businesses: Array<{ id: string; name: string; platform: boolean; createdAt: string; users: number; monthlyCents: number; status: PlanInfo["status"]; trialEndsAt: string; access: PlanInfo["access"]; term: PlanTerm | null; introEndsAt: string | null; taxAddressNeeded: boolean }>;
}

export const plan = {
  get: (b: string) => api<PlanInfo>(`/api/businesses/${b}/subscription`),
  checkout: (b: string, term: PlanTerm, agreeCommitment: boolean) => api<{ url: string }>(`/api/businesses/${b}/subscription/checkout`, { body: { term, agreeCommitment } }),
  finish: (b: string, sessionId: string) => api(`/api/businesses/${b}/subscription/finish`, { body: { sessionId } }),
  refresh: (b: string) => api(`/api/businesses/${b}/subscription/refresh`, { body: {} }),
  portal: (b: string) => api<{ url: string }>(`/api/businesses/${b}/subscription/portal`, { body: {} }),
  admin: () => api<AdminView>("/api/platform/admin"),
  connect: (publishableKey: string, secretKey: string) => api("/api/platform/stripe", { method: "PUT", body: { publishableKey, secretKey } }),
  makePlatformBusiness: () => api<{ id: string }>("/api/platform/business", { body: {} }),
  disconnect: () => api("/api/platform/stripe", { method: "DELETE" }),
};
