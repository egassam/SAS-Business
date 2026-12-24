import type { OverLimit, TextingApplication, TextingStatus } from "@sas/core";
import { api } from "./api";

export interface TextingView {
  status: TextingStatus | null;
  free: boolean;
  practice: boolean;
  needsPlan: boolean;
  yearly: boolean;
  onTrial: boolean;
  needsBooking: boolean;
  remindersOn: boolean;
  details: TextingApplication | null;
  /** What No SAS Business asks or says about the application. */
  note: string | null;
  overLimit: OverLimit | null;
  setupPaid: boolean;
  setupRefunded: boolean;
  /** The application has gone to the phone carriers. */
  sent: boolean;
  canResume: boolean;
  used: number;
  included: number;
  price: string;
}

export interface TextingAdminBusiness {
  id: string; name: string; status: TextingStatus; numberId: string | null; bookingSlug: string | null; details: TextingApplication | null; note: string | null;
  setupPaid: boolean; setupRefunded: boolean; requestedAt: string | null; submittedAt: string | null; approvedAt: string | null; ended: boolean;
}
export interface TextingAdmin {
  serverOn: boolean;
  businesses: TextingAdminBusiness[];
}
export type TextingStep = { step: "submitted"; numberId: string } | { step: "ask" | "turned_down"; note: string } | { step: "approved" | "number_gone" };

export const texting = {
  get: (b: string) => api<TextingView>(`/api/businesses/${b}/texting`),
  ask: (b: string, details: TextingApplication, overLimit: OverLimit) => api<TextingView & { url: string | null }>(`/api/businesses/${b}/texting`, { body: { details, overLimit, agree: true } }),
  overLimit: (b: string, overLimit: OverLimit) => api<TextingView>(`/api/businesses/${b}/texting/over-limit`, { method: "PUT", body: { overLimit } }),
  cancel: (b: string) => api<TextingView>(`/api/businesses/${b}/texting/cancel`, { body: {} }),
  resume: (b: string) => api<TextingView>(`/api/businesses/${b}/texting/resume`, { body: {} }),
  admin: () => api<TextingAdmin>("/api/platform/texting"),
  step: (b: string, step: TextingStep) => api<TextingAdmin & { emailed: boolean }>(`/api/platform/texting/${b}`, { body: step }),
};
