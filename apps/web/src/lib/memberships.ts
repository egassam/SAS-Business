import type { MemberStatus, MembershipAccess, MembershipPeriod, PlanFamily } from "@sas/core";
import { api } from "./api";

export interface MembershipPlan {
  id: string;
  name: string;
  access: MembershipAccess;
  visitsPerMonth: number | null;
  period: MembershipPeriod;
  priceCents: number;
  signupFeeCents: number;
  minTermMonths: number;
  earlyCancelFeeCents: number;
  discountPercent: number;
  family: PlanFamily;
  addonCents: number;
  maxPeople: number;
  taxable: boolean;
  active: boolean;
  summary: string;
  terms: string[];
}

export type PlanBody = Omit<MembershipPlan, "id" | "summary" | "terms">;

export interface MembershipSettings {
  cancelOnline: boolean;
  graceDays: number;
  waiver: { body: string; isDefault: boolean; updatedAt: string | null };
  defaultWaiver: string;
}

export interface MembershipRow {
  id: string;
  clientId: string;
  name: string;
  planName: string;
  people: number;
  status: MemberStatus;
  statusLabel: string;
  dueCents: number;
  oldestDue: string | null;
  nextBill: string | null;
  endsOn: string | null;
  frozenUntil: string | null;
  startDate: string;
}

export interface MembershipCharge {
  id: string;
  kind: "period" | "signup" | "early_cancel";
  periodStart: string | null;
  periodEnd: string | null;
  dueDate: string;
  cents: number;
  status: "due" | "paid" | "waived";
  receipt: number | null;
}

export interface MembershipDetail {
  id: string;
  clientId: string;
  name: string;
  plan: MembershipPlan;
  price: { periodCents: number; period: MembershipPeriod; taxable: boolean };
  status: MemberStatus;
  statusLabel: string;
  today: string;
  graceDays: number;
  startDate: string;
  minTermEnd: string | null;
  earlyCancelFeeCents: number;
  frozenOn: string | null;
  frozenUntil: string | null;
  cancelled: boolean;
  endsOn: string | null;
  paidThrough: string | null;
  nextBill: string | null;
  canAddPeople: boolean;
  people: Array<{ id: string; clientId: string; name: string; payer: boolean; visitsThisMonth: number }>;
  charges: MembershipCharge[];
  checkins: Array<{ date: string; at: string; name: string; overridden: boolean }>;
  signedName: string;
  signedAt: string;
}

export interface MemberDue {
  id: string;
  accountId: string;
  kind: MembershipCharge["kind"];
  periodStart: string | null;
  dueDate: string;
  cents: number;
  taxable: boolean;
  plan: string;
}

export interface ClientMembership {
  membership: { id: string; planName: string; status: MemberStatus; statusLabel: string; payer: boolean; discountPercent: number } | null;
  dues: MemberDue[];
}

export interface CheckInResult {
  memberId: string;
  accountId: string;
  clientId: string;
  name: string;
  planName: string;
  status: MemberStatus;
  statusLabel: string;
  visitsAllowed: number | null;
  visitsThisMonth: number;
  checkedIn: boolean;
  reason: string | null;
  overridden?: boolean;
  pastDue?: boolean;
}

export const CHARGE_NAMES: Record<MembershipCharge["kind"], string> = { period: "Membership dues", signup: "Sign-up fee", early_cancel: "Early-cancel fee" };

const b = (id: string) => `/api/businesses/${id}`;
export const memberships = {
  settings: (id: string) => api<MembershipSettings>(`${b(id)}/memberships/settings`),
  saveSettings: (id: string, body: { cancelOnline: boolean; graceDays: number }) => api(`${b(id)}/memberships/settings`, { method: "PUT", body }),
  saveWaiver: (id: string, body: { body: string } | { useDefault: true }) => api(`${b(id)}/memberships/waiver`, { method: "PUT", body }),
  plans: (id: string) => api<{ plans: MembershipPlan[] }>(`${b(id)}/membership-plans`),
  addPlan: (id: string, body: PlanBody) => api<{ id: string }>(`${b(id)}/membership-plans`, { body }),
  savePlan: (id: string, planId: string, body: PlanBody) => api(`${b(id)}/membership-plans/${planId}`, { method: "PUT", body }),
  list: (id: string) => api<{ today: string; graceDays: number; memberships: MembershipRow[] }>(`${b(id)}/memberships`),
  create: (id: string, body: { planId: string; clientId: string; otherClientIds: string[]; startDate: string; agreed: boolean; signedName: string }) =>
    api<{ id: string }>(`${b(id)}/memberships`, { body }),
  get: (id: string, accountId: string) => api<MembershipDetail>(`${b(id)}/memberships/${accountId}`),
  waiver: (id: string, accountId: string) => api<{ body: string; signedName: string; signedAt: string }>(`${b(id)}/memberships/${accountId}/waiver`),
  cards: (id: string, accountId: string) =>
    api<{ business: string; cards: Array<{ memberId: string; name: string; code: string; qrSvg: string }> }>(`${b(id)}/memberships/${accountId}/cards`),
  addPerson: (id: string, accountId: string, clientId: string) => api(`${b(id)}/memberships/${accountId}/people`, { body: { clientId } }),
  removePerson: (id: string, accountId: string, memberId: string) => api(`${b(id)}/memberships/${accountId}/people/${memberId}`, { method: "DELETE" }),
  freeze: (id: string, accountId: string, until: string | null) => api(`${b(id)}/memberships/${accountId}/freeze`, { body: { until } }),
  unfreeze: (id: string, accountId: string) => api(`${b(id)}/memberships/${accountId}/unfreeze`, { body: {} }),
  cancel: (id: string, accountId: string, body: { when: "now" | "period_end"; waiveEarlyFee: boolean }) =>
    api<{ endsOn: string; earlyFeeCents: number }>(`${b(id)}/memberships/${accountId}/cancel`, { body }),
  waiveCharge: (id: string, chargeId: string) => api(`${b(id)}/membership-charges/${chargeId}/waive`, { body: {} }),
  ofClient: (id: string, clientId: string) => api<ClientMembership>(`${b(id)}/clients/${clientId}/membership`),
  search: (id: string, q: string) =>
    api<{ members: Array<{ memberId: string; accountId: string; clientId: string; name: string; planName: string }> }>(`${b(id)}/check-in/search?q=${encodeURIComponent(q)}`),
  checkIn: (id: string, body: { code?: string; memberId?: string; override?: boolean }) => api<CheckInResult>(`${b(id)}/check-in`, { body }),
};
