import type { BrandPalette, MemberStatus, MembershipAccess, MembershipPeriod, PlanFamily } from "@sas/core";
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
  /** Offered on the public Join page. */
  online: boolean;
  /** Group classes: not included, included, or included with each class using a visit. */
  classes: "none" | "free" | "visit";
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
  payment: "manual" | "card";
  freezeAsked: boolean;
}

export interface MembershipCharge {
  id: string;
  kind: "period" | "signup" | "early_cancel" | "class_fee";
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
  payment: "manual" | "card";
  card: string | null;
  source: "desk" | "online";
  hasLink: boolean;
  freezeFrom: string | null;
  freezeTo: string | null;
  freezeRequests: FreezeRequest[];
}

export interface FreezeRequest {
  id: string;
  accountId?: string;
  name?: string;
  from: string;
  until: string;
  reason: string;
  at: string;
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

export const CHARGE_NAMES: Record<MembershipCharge["kind"], string> = { period: "Membership dues", signup: "Sign-up fee", early_cancel: "Early-cancel fee", class_fee: "Class late-cancel or no-show fee" };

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
  link: (id: string, accountId: string) => api<{ url: string; qrSvg: string; canEmail: boolean; stripeConnected: boolean }>(`${b(id)}/memberships/${accountId}/link`),
  emailLink: (id: string, accountId: string) => api(`${b(id)}/memberships/${accountId}/link/email`, { body: {} }),
  newLink: (id: string, accountId: string) => api(`${b(id)}/memberships/${accountId}/link/new`, { body: {} }),
  stopAutopay: (id: string, accountId: string) => api(`${b(id)}/memberships/${accountId}/stop-autopay`, { body: {} }),
  freezeRequests: (id: string) => api<{ requests: FreezeRequest[] }>(`${b(id)}/membership-freeze-requests`),
  answerFreeze: (id: string, requestId: string, answer: "approve" | "decline") => api<{ ok: true; emailed: boolean }>(`${b(id)}/membership-freeze-requests/${requestId}/${answer}`, { body: {} }),
  joinLink: (id: string) => api<{ path: string | null; url: string | null; qrSvg: string | null; ready: boolean; needs: string[]; emailReady: boolean }>(`${b(id)}/memberships/join-link`),
};

// ---- Public pages (no sign-in) ----------------------------------------------------------------

export type PayDone =
  | { status: "paid"; memberLink?: string | null }
  | { status: "action"; paymentId: string; clientSecret: string; setup: boolean }
  | { status: "failed"; message: string }
  /** A bank payment sent and clearing (3-5 business days). */
  | { status: "pending"; message: string };

export interface Quote { amountCents: number; feeCents: number; totalCents: number; feeLabel: string; taxCents?: number }

export interface MemberView {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  today: string;
  planName: string;
  planSummary: string;
  status: MemberStatus;
  statusLabel: string;
  people: Array<{ id: string; name: string; code: string; qrSvg: string }>;
  dueCents: number;
  dueTaxCents: number;
  due: Array<{ name: string; dueDate: string; cents: number }>;
  nextBill: string | null;
  nextBillCents: number | null;
  period: MembershipPeriod;
  paidThrough: string | null;
  card: string | null;
  autopay: boolean;
  cancelOnline: boolean;
  cancelled: boolean;
  endsOn: string | null;
  minTermEnd: string | null;
  earlyCancelFeeCents: number;
  frozen: boolean;
  frozenUntil: string | null;
  freezeFrom: string | null;
  freezeTo: string | null;
  freezeRequest: { from: string; until: string } | null;
  /** "Open the door" from the phone (a Kisi lock), when the business has it on. */
  door: { hoursToday: string } | null;
  cardPayments: boolean;
  publishableKey: string | null;
  methodTypes?: string[];
  /** A bank payment sent and still clearing. */
  bankPendingCents?: number;
  feeBps: number;
  surchargeNotice: string | null;
}

export const memberPage = {
  view: (token: string) => api<MemberView>("/api/member/view", { body: { token } }),
  quote: (token: string, confirmationTokenId: string) => api<Quote>("/api/member/quote", { body: { token, confirmationTokenId } }),
  card: (token: string, confirmationTokenId: string, expectedTotalCents: number) => api<PayDone>("/api/member/card", { body: { token, confirmationTokenId, expectedTotalCents } }),
  finish: (token: string, paymentId: string) => api<PayDone>("/api/member/finish", { body: { token, paymentId } }),
  cancel: (token: string) => api<{ endsOn: string; earlyFeeCents: number }>("/api/member/cancel", { body: { token } }),
  freeze: (token: string, body: { from: string; until: string; reason: string }) => api("/api/member/freeze", { body: { token, ...body } }),
  door: (token: string, body: { memberId: string; lat: number; lng: number; accuracy: number }) => api<{ ok: true; checkedIn: boolean }>("/api/member/door", { body: { token, ...body } }),
};

/** One day's door hours in minutes (close up to 1440), or null when closed; null for the week: any time. */
export type DoorHours = Array<{ open: number; close: number } | null> | null;
export interface DoorSettings {
  connected: boolean;
  lockId: string | null;
  lockName: string | null;
  lat: number | null;
  lng: number | null;
  radiusMeters: number;
  hours: DoorHours;
  membersOn: boolean;
  needs: string[];
  staffReady: boolean;
}
export interface KisiLock {
  id: string;
  name: string;
}

export const door = {
  settings: (id: string) => api<DoorSettings>(`/api/businesses/${id}/door-settings`),
  connect: (id: string, apiKey: string) => api<DoorSettings & { locks: KisiLock[] }>(`/api/businesses/${id}/door-settings/kisi`, { body: { apiKey } }),
  disconnect: (id: string) => api<DoorSettings>(`/api/businesses/${id}/door-settings/kisi`, { method: "DELETE" }),
  locks: (id: string) => api<{ locks: KisiLock[] }>(`/api/businesses/${id}/door-settings/locks`),
  save: (id: string, body: { lockId: string | null; lockName: string | null; lat: number | null; lng: number | null; radiusMeters: number; hours: DoorHours; membersOn: boolean }) =>
    api<DoorSettings>(`/api/businesses/${id}/door-settings`, { method: "PUT", body }),
  test: (id: string) => api(`/api/businesses/${id}/door/test`, { method: "POST" }),
  status: (id: string) => api<{ ready: boolean }>(`/api/businesses/${id}/door/status`),
  open: (id: string, memberId: string) => api(`/api/businesses/${id}/door/open`, { body: { memberId } }),
};

export interface JoinPlan extends MembershipPlan { maxPeople: number }
export interface JoinInfo {
  name: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  taxRateBps: number;
  plans: JoinPlan[];
  waiver: string;
  feeBps: number;
  surchargeNotice: string | null;
  publishableKey: string;
  bookingPath: string | null;
  /** Card, plus a bank account (us_bank_account) and Cash App Pay (cashapp) where the business takes them. */
  methodTypes?: string[];
}
export interface JoinPerson { name: string; email: string; phone: string }

export const joinPage = {
  get: (slug: string) => api<JoinInfo>(`/api/join/${encodeURIComponent(slug)}`),
  quote: (slug: string, body: { confirmationTokenId: string; planId: string; people: number }) => api<Quote>(`/api/join/${encodeURIComponent(slug)}/quote`, { body }),
  join: (slug: string, body: { confirmationTokenId: string; planId: string; payer: JoinPerson; others: JoinPerson[]; agreed: boolean; signedName: string; guardian: boolean; expectedTotalCents: number; website: string }) =>
    api<PayDone>(`/api/join/${encodeURIComponent(slug)}`, { body }),
  finish: (slug: string, paymentId: string) => api<PayDone>(`/api/join/${encodeURIComponent(slug)}/finish`, { body: { paymentId } }),
};
