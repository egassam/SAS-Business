import type { Consent, CustomAnswer, CustomQuestion, HealthHistory, IntakeKind, Signature } from "@sas/core";
import { api, type BrandPalette } from "./api";

export interface IntakeSummary {
  healthHistory: { id: string; date: string; due: boolean } | null;
  consent: { id: string; date: string } | null;
  needed: IntakeKind[];
  cautions: string[];
  forms: Array<{ id: string; kind: IntakeKind; date: string; mode: "link" | "in_person"; signedBy: string }>;
  openLinks: Array<{ id: string; kinds: IntakeKind[]; expiresAt: string }>;
  /** Front desk: status only (no answers). */
  limited?: boolean;
}

export interface IntakeFormDetail {
  id: string;
  clientId: string;
  clientName: string;
  kind: IntakeKind;
  date: string;
  signedAt: string;
  mode: "link" | "in_person";
  content: HealthHistory | Consent;
  signature: Signature;
}

export interface IntakePageInfo {
  business: string;
  palette: BrandPalette | null;
  logoDataUrl: string | null;
  phone: string;
  phoneVia?: string;
  kinds: IntakeKind[];
  consentText: string;
  privacyNotice: boolean;
  /** Ask whether every provider here may see the client's information (more than one provider here). */
  askSharing: boolean;
  /** The owner's own questions, at the end of the health history. */
  questions: CustomQuestion[];
  today: string;
  inPerson: boolean;
}

export interface IntakeSettings {
  consentText: string;
  usingDefault: boolean;
  defaultConsentText: string;
  privacyNotice: boolean;
  linkDays: number;
  linkInEmails: boolean;
  linkAddress: string | null;
  questions: CustomQuestion[];
}

const b = (businessId: string) => `/api/businesses/${businessId}`;

export const intake = {
  summary: (businessId: string, clientId: string) => api<IntakeSummary>(`${b(businessId)}/clients/${clientId}/intake`),
  form: (businessId: string, formId: string) => api<IntakeFormDetail>(`${b(businessId)}/intake/forms/${formId}`),
  request: (businessId: string, clientId: string, body: { kinds: IntakeKind[]; mode: "link" | "in_person"; emailTo?: { base: string } }) =>
    api<{ id: string; token: string; expiresAt: string; emailed: boolean }>(`${b(businessId)}/clients/${clientId}/intake/requests`, { body }),
  cancel: (businessId: string, requestId: string) => api(`${b(businessId)}/intake/requests/${requestId}/cancel`, { body: {} }),
  settings: (businessId: string) => api<IntakeSettings>(`${b(businessId)}/intake/settings`),
  saveSettings: (businessId: string, body: { consentText: string; privacyNotice: boolean; linkDays: number; linkInEmails: boolean; questions?: CustomQuestion[] }) =>
    api(`${b(businessId)}/intake/settings`, { method: "PUT", body }),
  open: (token: string) => api<IntakePageInfo>("/api/intake/open", { body: { token } }),
  submit: (body: { token: string; healthHistory?: HealthHistory; consent?: { agreed: boolean; privacyNoticeReceived: boolean; shareWithPractice?: boolean }; signature: Signature; customAnswers?: Record<string, CustomAnswer> }) =>
    api<{ ok: true; inPerson: boolean }>("/api/intake/submit", { body }),
};

/** The address of the client's form page for a token (the token stays after "#", never sent to the server). */
export const intakeLink = (token: string) => `${window.location.origin}/intake#${token}`;
