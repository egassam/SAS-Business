/**
 * Intake forms: a health history and a consent to treatment, filled in by the
 * client (at the front desk or by a private link) and signed by typing a name.
 * The questions live here so the server checks exactly what the screens ask.
 * Everything a client writes is health information: stored encrypted, never in
 * logs, URLs, emails or AI prompts.
 */
import { bodyMapProblem, CLIENT_MARK_KINDS, type BodyMark } from "./soap.js";

export type IntakeKind = "health_history" | "training" | "beauty" | "consent" | "training_consent" | "insurance";
export const INTAKE_KINDS: readonly IntakeKind[] = ["health_history", "training", "beauty", "insurance", "consent", "training_consent"];
export const INTAKE_LABELS: Record<IntakeKind, string> = {
  health_history: "Health history",
  training: "Personal training form",
  beauty: "Beauty form and consent",
  consent: "Consent to treatment",
  training_consent: "Personal training consent",
  insurance: "Insurance",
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
  /** Answers to the owner's own questions (forms signed after 2026-12-14 may have them). */
  custom?: CustomAnswerRecord[];
  /** Where it hurts, tapped on a body map (2026-12-20; optional): pain, tension or numbness only. */
  painMarks?: BodyMark[];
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
  /** How they signed: a typed name (the default, and every form before 2026-12-14) or drawn. */
  method?: "typed" | "drawn";
  /** Pen strokes, when drawn (see SIGNATURE_BOX). The typed name is kept too, to say who signed. */
  drawing?: string;
}

export const DEFAULT_CONSENT_TEXT = [
  "I understand that massage therapy is for relaxation, stress reduction and relief of muscle tension. It is not a substitute for medical care, and the massage therapist does not diagnose illness or prescribe medication.",
  "I have answered the health questions truthfully and completely, and I will tell the massage therapist about any change in my health.",
  "I will tell the massage therapist right away if I feel any discomfort or pain, so the pressure or technique can be changed. I can ask to stop the session at any time.",
  "I understand that I will be properly draped during the session and that only the area being worked on will be uncovered.",
  "I understand that the therapist may refuse or stop treatment if a health condition makes massage unsafe.",
].join("\n\n");

/** What personal training clients agree to (owner chose this wording, 2026-12-24). Owners can change it. */
export const DEFAULT_TRAINING_CONSENT_TEXT = [
  "I understand that exercise has risks, such as sore muscles, strains, falls and, rarely, heart problems. Personal training is not medical care, and my trainer does not diagnose or treat illness.",
  "I have answered the health questions truthfully and completely, and I will tell my trainer about any change in my health.",
  "I will stop and tell my trainer right away if I feel pain, dizziness, chest pain or trouble breathing. I can stop or skip any exercise at any time.",
  "I understand that my trainer may use light touch to correct my form, and I can say no to that at any time.",
  "I understand that my trainer may change or stop a session, or ask for a doctor's OK, if training may not be safe for me.",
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
  if (h.painMarks !== undefined) {
    const problem = bodyMapProblem(h.painMarks, [], CLIENT_MARK_KINDS);
    if (problem) p.painMarks = problem;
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
  if (s.name.trim().length < 2) p.name = s.method === "drawn" ? "Type your full name under your signature." : "Type your full name to sign.";
  if (s.name.length > SHORT_LIMIT) p.name = `Keep this under ${SHORT_LIMIT} characters.`;
  if (s.method === "drawn") {
    const d = drawingProblem(s.drawing);
    if (d) p.drawing = d;
  }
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

// ---- Custom questions (owner, 2026-12-14) -----------------------------------------------
// The owner's own questions at the end of the health history. Their wording is copied into
// each signed form with the answer, so later edits never change a signed form.

export const CUSTOM_QUESTION_KINDS = ["yes_no", "short", "long", "one", "many"] as const;
export type CustomQuestionKind = (typeof CUSTOM_QUESTION_KINDS)[number];
export const CUSTOM_QUESTION_LABELS: Record<CustomQuestionKind, string> = {
  yes_no: "Yes or no",
  short: "Short answer",
  long: "Long answer",
  one: "Pick one",
  many: "Pick several",
};

export interface CustomQuestion {
  id: string;
  kind: CustomQuestionKind;
  label: string;
  /** For "one" and "many". */
  options: string[];
  required: boolean;
}

export type CustomAnswer = boolean | string | string[] | null;

/** A signed answer, with the question's wording as it was when signed. */
export interface CustomAnswerRecord {
  question: string;
  kind: CustomQuestionKind;
  answer: CustomAnswer;
}

export const MAX_CUSTOM_QUESTIONS = 30;
export const MAX_CUSTOM_OPTIONS = 12;
const QUESTION_LIMIT = 300;
const OPTION_LIMIT = 100;
const hasChoices = (k: CustomQuestionKind) => k === "one" || k === "many";

/** Problems with the owner's question list, or null when it can be saved. */
export function customQuestionsProblem(qs: CustomQuestion[]): string | null {
  if (qs.length > MAX_CUSTOM_QUESTIONS) return `Add up to ${MAX_CUSTOM_QUESTIONS} questions.`;
  const ids = new Set<string>();
  for (const [i, q] of qs.entries()) {
    const n = `Question ${i + 1}`;
    if (!/^[a-z0-9]{4,20}$/.test(q.id) || ids.has(q.id)) return `${n} could not be saved. Reload the page and try again.`;
    ids.add(q.id);
    if (!CUSTOM_QUESTION_KINDS.includes(q.kind)) return `${n}: choose the kind of answer.`;
    if (!q.label.trim()) return `${n}: write the question.`;
    if (q.label.length > QUESTION_LIMIT) return `${n}: keep the question under ${QUESTION_LIMIT} characters.`;
    if (hasChoices(q.kind)) {
      const opts = q.options.map((o) => o.trim()).filter(Boolean);
      if (opts.length < 2) return `${n}: add at least 2 choices.`;
      if (opts.length > MAX_CUSTOM_OPTIONS) return `${n}: add up to ${MAX_CUSTOM_OPTIONS} choices.`;
      if (opts.some((o) => o.length > OPTION_LIMIT)) return `${n}: keep each choice under ${OPTION_LIMIT} characters.`;
      if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return `${n}: each choice must be different.`;
    }
  }
  return null;
}

/** Trims the list as it is saved: choices only where they belong, no blank choices. */
export function cleanCustomQuestions(qs: CustomQuestion[]): CustomQuestion[] {
  return qs.map((q) => ({
    id: q.id,
    kind: q.kind,
    label: q.label.trim(),
    options: hasChoices(q.kind) ? q.options.map((o) => o.trim()).filter(Boolean) : [],
    required: q.required === true,
  }));
}

const blank = (a: CustomAnswer | undefined) => a === null || a === undefined || a === "" || (Array.isArray(a) && a.length === 0);

/** Problems with a client's answers, by question id, in the client's words. Empty when fine. */
export function customAnswerProblems(qs: CustomQuestion[], answers: Record<string, CustomAnswer>): Record<string, string> {
  const p: Record<string, string> = {};
  for (const q of qs) {
    const a = answers[q.id];
    if (blank(a)) {
      if (q.required) p[q.id] = q.kind === "yes_no" ? "Choose yes or no." : hasChoices(q.kind) ? "Choose an answer." : "Answer this question.";
      continue;
    }
    if (q.kind === "yes_no" && typeof a !== "boolean") p[q.id] = "Choose yes or no.";
    else if ((q.kind === "short" || q.kind === "long") && (typeof a !== "string" || a.length > (q.kind === "short" ? 200 : TEXT_LIMIT)))
      p[q.id] = `Keep this under ${q.kind === "short" ? 200 : TEXT_LIMIT} characters.`;
    else if (q.kind === "one" && (typeof a !== "string" || !q.options.includes(a))) p[q.id] = "Choose from the list.";
    else if (q.kind === "many" && (!Array.isArray(a) || a.some((x) => !q.options.includes(x)))) p[q.id] = "Choose from the list.";
  }
  return p;
}

/** The answers as they are signed: every question in order, with its wording. */
export function customAnswerRecords(qs: CustomQuestion[], answers: Record<string, CustomAnswer>): CustomAnswerRecord[] {
  return qs.map((q) => {
    const a = answers[q.id];
    let answer: CustomAnswer = null;
    if (!blank(a)) {
      if (q.kind === "many") answer = q.options.filter((o) => (a as string[]).includes(o));
      else if (typeof a === "string") answer = a.trim() || null;
      else answer = a as boolean;
    }
    return { question: q.label, kind: q.kind, answer };
  });
}

/** An answer in words, for staff screens and printouts. */
export function customAnswerText(r: CustomAnswerRecord): string {
  if (r.answer === null) return "No answer";
  if (typeof r.answer === "boolean") return r.answer ? "Yes" : "No";
  if (Array.isArray(r.answer)) return r.answer.join(", ");
  return r.answer;
}

// ---- Drawn signatures (owner, 2026-12-14: the client chooses to draw or type) ------------
// A drawing is kept as pen strokes in a 300 by 100 box ("M x y L x y ..."), numbers only,
// so it can be shown as an image without storing a picture file. It is encrypted with the
// rest of the signature.

export const SIGNATURE_BOX = { width: 300, height: 100 };
const DRAWING_LIMIT = 40_000;

export function drawingProblem(d: string | undefined): string | null {
  if (!d) return "Draw your signature in the box, or choose to type your name.";
  if (d.length > DRAWING_LIMIT || !/^(M|L| |\d|\.)+$/.test(d)) return "The signature could not be read. Clear it and draw it again.";
  // A dot or a tiny mark is not a signature.
  if ((d.match(/L/g) ?? []).length < 5) return "Draw your signature in the box, or choose to type your name.";
  return null;
}
