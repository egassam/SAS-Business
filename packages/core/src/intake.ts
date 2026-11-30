/**
 * Intake forms: a health history and a consent to treatment, filled in by the
 * client (at the front desk or by a private link) and signed by typing a name.
 * The questions live here so the server checks exactly what the screens ask.
 * Everything a client writes is health information: stored encrypted, never in
 * logs, URLs, emails or AI prompts.
 */

export type IntakeKind = "health_history" | "consent";
export const INTAKE_KINDS: readonly IntakeKind[] = ["health_history", "consent"];
export const INTAKE_LABELS: Record<IntakeKind, string> = {
  health_history: "Health history",
  consent: "Consent to treatment",
};

/** A health history older than this should be updated (asked again). */
export const HEALTH_HISTORY_VALID_MONTHS = 12;

export interface Condition {
  id: string;
  label: string;
  /** Worth checking before treatment (may change or rule out massage). Shown highlighted to the therapist. */
  caution: boolean;
}

export const CONDITIONS: readonly Condition[] = [
  { id: "high_blood_pressure", label: "High blood pressure", caution: true },
  { id: "heart", label: "Heart condition", caution: true },
  { id: "blood_clots", label: "Blood clots or deep vein thrombosis (DVT)", caution: true },
  { id: "varicose_veins", label: "Varicose veins", caution: true },
  { id: "diabetes", label: "Diabetes", caution: true },
  { id: "cancer", label: "Cancer (now or in the past)", caution: true },
  { id: "recent_surgery", label: "Surgery in the last 6 months", caution: true },
  { id: "recent_injury", label: "Recent injury, sprain or fracture", caution: true },
  { id: "pregnant", label: "Pregnant", caution: true },
  { id: "contagious", label: "Fever, flu or another contagious illness", caution: true },
  { id: "skin", label: "Skin condition, rash or open wound", caution: true },
  { id: "osteoporosis", label: "Osteoporosis", caution: true },
  { id: "numbness", label: "Numbness or tingling", caution: true },
  { id: "seizures", label: "Seizures or epilepsy", caution: true },
  { id: "arthritis", label: "Arthritis", caution: false },
  { id: "fibromyalgia", label: "Fibromyalgia", caution: false },
  { id: "headaches", label: "Headaches or migraines", caution: false },
  { id: "back_neck", label: "Back or neck problems", caution: false },
  { id: "anxiety", label: "Anxiety or high stress", caution: false },
  { id: "other", label: "Something else (please describe below)", caution: false },
];

export const PRESSURE_CHOICES = ["light", "medium", "firm", "not_sure"] as const;
export type PressureChoice = (typeof PRESSURE_CHOICES)[number];
export const PRESSURE_LABELS: Record<PressureChoice, string> = { light: "Light", medium: "Medium", firm: "Firm", not_sure: "Not sure" };

export interface HealthHistory {
  dateOfBirth: string;
  emergencyName: string;
  emergencyPhone: string;
  reason: string;
  painAreas: string;
  pressure: PressureChoice;
  hadMassageBefore: boolean | null;
  conditions: string[];
  conditionDetails: string;
  medications: string;
  allergies: string;
  physicianCare: string;
  other: string;
}

export interface Consent {
  /** The exact wording the client agreed to (copied at signing, so later edits never change a signed form). */
  text: string;
  agreed: boolean;
  privacyNoticeReceived: boolean;
}

export interface Signature {
  name: string;
  /** "client", or "guardian" when a parent or guardian signs for the client. */
  signer: "client" | "guardian";
  relationship: string;
}

export const DEFAULT_CONSENT_TEXT = [
  "I understand that massage therapy is for relaxation, stress reduction and relief of muscle tension. It is not a substitute for medical care, and the massage therapist does not diagnose illness or prescribe medication.",
  "I have answered the health questions truthfully and completely, and I will tell the massage therapist about any change in my health.",
  "I will tell the massage therapist right away if I feel any discomfort or pain, so the pressure or technique can be changed. I can ask to stop the session at any time.",
  "I understand that I will be properly draped during the session and that only the area being worked on will be uncovered.",
  "I understand that the therapist may refuse or stop treatment if a health condition makes massage unsafe.",
].join("\n\n");

export const EMPTY_HEALTH_HISTORY: HealthHistory = {
  dateOfBirth: "",
  emergencyName: "",
  emergencyPhone: "",
  reason: "",
  painAreas: "",
  pressure: "not_sure",
  hadMassageBefore: null,
  conditions: [],
  conditionDetails: "",
  medications: "",
  allergies: "",
  physicianCare: "",
  other: "",
};

const TEXT_LIMIT = 2000;
const SHORT_LIMIT = 120;

/** Problems with a health history, by field, in words the client understands. Empty when it is fine. */
export function healthHistoryProblems(h: HealthHistory, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(h.dateOfBirth) || h.dateOfBirth > today || h.dateOfBirth < "1900-01-01") p.dateOfBirth = "Enter your date of birth.";
  if (!h.emergencyName.trim()) p.emergencyName = "Enter an emergency contact's name.";
  if (!h.emergencyPhone.trim()) p.emergencyPhone = "Enter an emergency contact's phone number.";
  if (!PRESSURE_CHOICES.includes(h.pressure)) p.pressure = "Choose a pressure.";
  if (h.hadMassageBefore === null) p.hadMassageBefore = "Choose yes or no.";
  const known = new Set(CONDITIONS.map((c) => c.id));
  if (h.conditions.some((c) => !known.has(c))) p.conditions = "Choose from the list.";
  if (h.conditions.includes("other") && !h.conditionDetails.trim()) p.conditionDetails = "Describe the other condition.";
  for (const [k, max] of [["emergencyName", SHORT_LIMIT], ["emergencyPhone", 40], ["reason", TEXT_LIMIT], ["painAreas", TEXT_LIMIT], ["conditionDetails", TEXT_LIMIT], ["medications", TEXT_LIMIT], ["allergies", TEXT_LIMIT], ["physicianCare", TEXT_LIMIT], ["other", TEXT_LIMIT]] as const) {
    if (h[k].length > max) p[k] = `Keep this under ${max} characters.`;
  }
  return p;
}

export function consentProblems(c: Consent): Record<string, string> {
  const p: Record<string, string> = {};
  if (!c.agreed) p.agreed = "Check the box to agree before signing.";
  return p;
}

export function signatureProblems(s: Signature): Record<string, string> {
  const p: Record<string, string> = {};
  if (s.name.trim().length < 2) p.name = "Type your full name to sign.";
  if (s.name.length > SHORT_LIMIT) p.name = `Keep this under ${SHORT_LIMIT} characters.`;
  if (s.signer === "guardian" && !s.relationship.trim()) p.relationship = "Enter your relationship to the client (for example parent).";
  return p;
}

/** Conditions the client checked that are worth a look before treatment. */
export function cautionConditions(h: Pick<HealthHistory, "conditions">): Condition[] {
  return CONDITIONS.filter((c) => c.caution && h.conditions.includes(c.id));
}

/** Whether a health history signed on `signedDate` should be updated by `today` (both YYYY-MM-DD). */
export function healthHistoryDue(signedDate: string | null, today: string): boolean {
  if (!signedDate) return true;
  const [y, m, d] = signedDate.split("-").map(Number) as [number, number, number];
  const due = new Date(Date.UTC(y, m - 1 + HEALTH_HISTORY_VALID_MONTHS, d)).toISOString().slice(0, 10);
  return today >= due;
}
