import type { BeautyIntake, ClaimPerson, InsuranceIntake, IntakePolicy, Consent, CustomAnswer, CustomQuestion, HealthHistory, IntakeKind, Signature, TrainingIntake } from "@sas/core";
import { api, type BrandPalette } from "./api";

export interface IntakeSummary {
  healthHistory: { id: string; date: string; due: boolean } | null;
  consent: { id: string; date: string } | null;
  /** Only for clients who come for personal training. */
  trainingConsent: { id: string | null; date: string | null } | null;
  /** Only where insurance is billed. */
  insurance: { id: string | null; date: string | null; due: boolean } | null;
  insuranceOn: boolean;
  /** Only for clients who come for personal training. */
  training: { id: string | null; date: string | null; due: boolean } | null;
  trainingOn: boolean;
  trainingOnly: boolean;
  /** They come for something the health history and consent are for. */
  healthAsked: boolean;
  /** Only for clients who come for lashes, brows, waxing or tanning. */
  beauty: { id: string | null; date: string | null; due: boolean } | null;
  beautyOn: boolean;
  /** Clients here are asked for the health history and consent (More, Modules, Intake forms). */
  healthForms: boolean;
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
  content: HealthHistory | TrainingIntake | BeautyIntake | Consent | InsuranceIntake;
  signature: Signature;
  cards: InsuranceCard[];
}
export interface InsuranceCard {
  id: string;
  policy: 0 | 1;
  side: "front" | "back";
}
/** Insurance a client typed, waiting to be compared with the card. */
export interface InsuranceToCheck {
  formId: string;
  date: string;
  answers: InsuranceIntake;
  cards: InsuranceCard[];
  payers: Array<{ id: string; name: string }>;
  matches: Array<string | null>;
  ends: string[];
  keeps: string | null;
}

export interface IntakePageInfo {
  business: string;
  palette: BrandPalette | null;
  logoDataUrl: string | null;
  phone: string;
  phoneVia?: string;
  kinds: IntakeKind[];
  consentText: string;
  trainingConsentText: string;
  beautyConsentText: string;
  privacyNotice: boolean;
  /** Ask whether every provider here may see the client's information (more than one provider here). */
  askSharing: boolean;
  /** The owner's own questions, at the end of the health history. */
  questions: CustomQuestion[];
  insuranceText: string | null;
  insuranceOnFile: boolean;
  birthdayEmail: boolean;
  today: string;
  inPerson: boolean;
}

export interface IntakeSettings {
  consentText: string;
  usingDefault: boolean;
  defaultConsentText: string;
  /** Null: no personal training services. */
  trainingConsentText: string | null;
  defaultTrainingConsentText: string;
  privacyNotice: boolean;
  linkDays: number;
  linkInEmails: boolean;
  linkAddress: string | null;
  /** Null: this business doesn't bill insurance. */
  insuranceText: string | null;
  defaultInsuranceText: string;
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
  saveSettings: (businessId: string, body: { consentText: string; trainingConsentText?: string; privacyNotice: boolean; linkDays: number; linkInEmails: boolean; questions?: CustomQuestion[]; insuranceText?: string }) =>
    api(`${b(businessId)}/intake/settings`, { method: "PUT", body }),
  open: (token: string) => api<IntakePageInfo>("/api/intake/open", { body: { token } }),
  submit: (body: { token: string; healthHistory?: HealthHistory; training?: TrainingIntake; beauty?: BeautyIntake; beautyConsent?: { agreed: boolean; privacyNoticeReceived: boolean; shareWithPractice?: boolean }; consent?: { agreed: boolean; privacyNoticeReceived: boolean; shareWithPractice?: boolean }; trainingConsent?: { agreed: boolean; privacyNoticeReceived: boolean; shareWithPractice?: boolean }; insurance?: Omit<InsuranceIntake, "permission"> & { permissionAgreed: boolean; cards: Array<{ policy: 0 | 1; side: "front" | "back"; image: string }> }; signature: Signature; customAnswers?: Record<string, CustomAnswer> }) =>
    api<{ ok: true; inPerson: boolean }>("/api/intake/submit", { body }),
  prefill: (token: string, dateOfBirth: string) => api<{ person: ClaimPerson; policies: IntakePolicy[] }>("/api/intake/prefill", { body: { token, dateOfBirth } }),
  toCheck: (businessId: string, clientId: string) => api<{ waiting: InsuranceToCheck | null }>(`${b(businessId)}/clients/${clientId}/insurance-check`),
  finishCheck: (businessId: string, clientId: string, formId: string, body: { use: boolean; payerIds: Array<string | null> }) => api(`${b(businessId)}/clients/${clientId}/insurance-check/${formId}`, { body }),
  cardUrl: (businessId: string, cardId: string) => `${b(businessId)}/intake/cards/${cardId}`,
};

/** The address of the client's form page for a token (the token stays after "#", never sent to the server). */
export const intakeLink = (token: string) => `${window.location.origin}/intake#${token}`;
