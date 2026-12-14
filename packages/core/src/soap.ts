/**
 * SOAP notes (Subjective, Objective, Assessment, Plan) with massage-therapy
 * details. A note is a draft until it is signed; signed notes never change,
 * and corrections are added as dated addenda.
 */

export interface BodyRegion {
  id: string;
  label: string;
  view: "front" | "back";
}

export const BODY_REGIONS: BodyRegion[] = [
  { id: "head", label: "Head and face", view: "front" },
  { id: "neck_front", label: "Front of neck", view: "front" },
  { id: "chest", label: "Chest", view: "front" },
  { id: "abdomen", label: "Abdomen", view: "front" },
  { id: "shoulder_l", label: "Left shoulder", view: "front" },
  { id: "shoulder_r", label: "Right shoulder", view: "front" },
  { id: "arm_l", label: "Left arm", view: "front" },
  { id: "arm_r", label: "Right arm", view: "front" },
  { id: "hand_l", label: "Left hand and wrist", view: "front" },
  { id: "hand_r", label: "Right hand and wrist", view: "front" },
  { id: "hip_l", label: "Left hip", view: "front" },
  { id: "hip_r", label: "Right hip", view: "front" },
  { id: "thigh_front_l", label: "Front of left thigh", view: "front" },
  { id: "thigh_front_r", label: "Front of right thigh", view: "front" },
  { id: "knee_l", label: "Left knee", view: "front" },
  { id: "knee_r", label: "Right knee", view: "front" },
  { id: "shin_l", label: "Left shin", view: "front" },
  { id: "shin_r", label: "Right shin", view: "front" },
  { id: "foot_l", label: "Left foot and ankle", view: "front" },
  { id: "foot_r", label: "Right foot and ankle", view: "front" },
  { id: "neck_back", label: "Back of neck", view: "back" },
  { id: "upper_back", label: "Upper back", view: "back" },
  { id: "mid_back", label: "Mid back", view: "back" },
  { id: "lower_back", label: "Lower back", view: "back" },
  { id: "glute_l", label: "Left glute", view: "back" },
  { id: "glute_r", label: "Right glute", view: "back" },
  { id: "hamstring_l", label: "Left hamstring", view: "back" },
  { id: "hamstring_r", label: "Right hamstring", view: "back" },
  { id: "calf_l", label: "Left calf", view: "back" },
  { id: "calf_r", label: "Right calf", view: "back" },
];

export const PRESSURES = ["Light", "Medium", "Firm", "Deep"] as const;

export const TECHNIQUES = [
  "Swedish",
  "Deep tissue",
  "Trigger point",
  "Myofascial release",
  "Sports",
  "Stretching",
  "Prenatal",
  "Hot stone",
  "Cupping",
  "Lymphatic drainage",
  "Reflexology",
  "Craniosacral",
] as const;

/**
 * SOAP note templates by specialty (owner, 2026-12-14): chiropractic, physical therapy and
 * acupuncture get their own techniques and fields; a note's template comes from its author's
 * specialty, so each provider sees only their own. Massage (and everyone else) keeps the
 * original note unchanged.
 */
export type SoapTemplateId = "massage" | "chiropractic" | "physical_therapy" | "acupuncture";

export interface SoapField {
  id: string;
  label: string;
  /** text: one line; long: a paragraph; many: tick any of `options`. */
  kind: "text" | "long" | "many";
  options?: readonly string[];
  hint?: string;
}

export interface SoapTemplate {
  id: SoapTemplateId;
  label: string;
  techniques: readonly string[];
  /** Shows the massage pressure choice. */
  pressure: boolean;
  fields: readonly SoapField[];
  /** Section hints, in the provider's own words. */
  hints: Record<"subjective" | "objective" | "assessment" | "plan", string>;
}

const SPINE = [
  ...Array.from({ length: 7 }, (_, i) => `C${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `T${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `L${i + 1}`),
  "Sacrum",
  "Coccyx",
  "Left SI joint",
  "Right SI joint",
  "Pelvis",
  "Extremities",
] as const;

export const SOAP_TEMPLATES: Record<SoapTemplateId, SoapTemplate> = {
  massage: {
    id: "massage",
    label: "Massage therapy",
    techniques: TECHNIQUES,
    pressure: true,
    fields: [],
    hints: {
      subjective: "What the client tells you: concerns, pain, history, goals for today.",
      objective: "What you observe and find: posture, range of motion, tension, trigger points.",
      assessment: "Your view of the findings and how the client responded.",
      plan: "Next steps: frequency, homework, stretches, referrals.",
    },
  },
  chiropractic: {
    id: "chiropractic",
    label: "Chiropractic",
    techniques: ["Diversified", "Activator", "Gonstead", "Thompson drop table", "Flexion-distraction", "Toggle recoil", "Extremity adjusting", "Soft tissue work", "Instrument-assisted", "Mechanical traction", "Electrical stimulation", "Ultrasound", "Heat or ice", "Kinesio taping", "Therapeutic exercise"],
    pressure: false,
    fields: [
      { id: "segments", label: "Segments adjusted", kind: "many", options: SPINE },
      { id: "findings", label: "Range of motion and orthopedic or neurological tests", kind: "long", hint: "For example: cervical rotation limited to the left, positive Kemp's test on the right." },
      { id: "homeCare", label: "Home care advice", kind: "long" },
    ],
    hints: {
      subjective: "Chief complaint, onset, pain quality and what makes it better or worse; changes since the last visit.",
      objective: "Posture, palpation, subluxation findings, range of motion and tests.",
      assessment: "Your findings and response to care: improving, unchanged or worse.",
      plan: "Treatment frequency, next visit, home care, re-exam date, referrals.",
    },
  },
  physical_therapy: {
    id: "physical_therapy",
    label: "Physical therapy",
    techniques: ["Therapeutic exercise", "Manual therapy", "Joint mobilization", "Neuromuscular re-education", "Gait training", "Balance training", "Functional training", "Dry needling", "Electrical stimulation", "Ultrasound", "Traction", "Heat or ice", "Kinesio taping", "Patient education"],
    pressure: false,
    fields: [
      { id: "measures", label: "Range of motion, strength and measures", kind: "long", hint: "For example: knee flexion 95°, quad strength 4/5, timed up and go 12 seconds." },
      { id: "exercises", label: "Exercises done (sets, reps, load)", kind: "long" },
      { id: "homeProgram", label: "Home exercise program", kind: "long" },
      { id: "goals", label: "Goals and progress", kind: "long" },
    ],
    hints: {
      subjective: "Patient report: pain, function, what they can and can't do, how they did with the home program.",
      objective: "Measures and tests, observation, what was done today and how they tolerated it.",
      assessment: "Progress toward goals, limitations, response to treatment.",
      plan: "Frequency and duration, next session's focus, home program changes, re-evaluation date.",
    },
  },
  acupuncture: {
    id: "acupuncture",
    label: "Acupuncture",
    techniques: ["Acupuncture", "Electroacupuncture", "Auricular", "Cupping", "Moxibustion", "Gua sha", "Tui na", "Heat lamp", "Herbal recommendation", "Dietary advice"],
    pressure: false,
    fields: [
      { id: "tongue", label: "Tongue", kind: "text" },
      { id: "pulse", label: "Pulse", kind: "text" },
      { id: "pattern", label: "Pattern or diagnosis", kind: "text" },
      { id: "points", label: "Points used", kind: "long", hint: "For example: LI4, ST36 bilateral, SP6 left." },
      { id: "needles", label: "Number of needles", kind: "text" },
      { id: "retention", label: "Retention time (minutes)", kind: "text" },
    ],
    hints: {
      subjective: "Chief complaint, sleep, digestion, energy, emotions; changes since the last visit.",
      objective: "Tongue, pulse and palpation findings; how the client responded to treatment.",
      assessment: "Pattern and progress.",
      plan: "Treatment frequency, points to continue, herbs or lifestyle advice, next visit.",
    },
  },
};

/** The note template for a provider's specialty: their own for chiropractic, physical therapy and acupuncture; massage for everyone else. */
export function soapTemplateFor(specialty: string | null | undefined): SoapTemplateId {
  return specialty === "chiropractic" || specialty === "physical_therapy" || specialty === "acupuncture" ? specialty : "massage";
}

export interface SoapContent {
  /** Left out on notes made before templates (2026-12-14): massage. */
  template?: SoapTemplateId;
  /** The template's own fields, by field id. */
  details?: Record<string, string | string[]>;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  areas: string[];
  pressure: (typeof PRESSURES)[number] | "";
  techniques: string[];
  painBefore: number | null;
  painAfter: number | null;
}

export const EMPTY_SOAP: SoapContent = {
  subjective: "",
  objective: "",
  assessment: "",
  plan: "",
  areas: [],
  pressure: "",
  techniques: [],
  painBefore: null,
  painAfter: null,
};

const MAX_TEXT = 10_000;

/** Returns a plain-language problem, or null when the note can be saved. */
export function validateSoap(c: SoapContent): string | null {
  for (const k of ["subjective", "objective", "assessment", "plan"] as const) {
    if (typeof c[k] !== "string" || c[k].length > MAX_TEXT) return "Each section can be up to 10,000 characters.";
  }
  if (!Array.isArray(c.areas) || c.areas.some((a) => !BODY_REGIONS.some((r) => r.id === a))) return "Unknown body area.";
  if (c.pressure !== "" && !PRESSURES.includes(c.pressure)) return "Unknown pressure.";
  if (!Array.isArray(c.techniques) || c.techniques.length > 30 || c.techniques.some((t) => typeof t !== "string" || t.length > 60)) {
    return "Techniques could not be saved.";
  }
  for (const p of [c.painBefore, c.painAfter]) {
    if (p !== null && (!Number.isInteger(p) || p < 0 || p > 10)) return "Pain is rated from 0 to 10.";
  }
  if (c.template !== undefined && !(c.template in SOAP_TEMPLATES)) return "Unknown note template.";
  const t = SOAP_TEMPLATES[c.template ?? "massage"];
  if (c.pressure !== "" && !t.pressure) return "Pressure isn't part of this note.";
  for (const [id, v] of Object.entries(c.details ?? {})) {
    const f = t.fields.find((x) => x.id === id);
    if (!f) return "Unknown note field.";
    if (f.kind === "many") {
      if (!Array.isArray(v) || v.some((o) => !f.options!.includes(o))) return `Choose ${f.label.toLowerCase()} from the list.`;
    } else if (typeof v !== "string" || v.length > (f.kind === "long" ? MAX_TEXT : 200)) return `${f.label} is too long.`;
  }
  return null;
}

/** A signed note needs at least something written in it. */
export function readyToSign(c: SoapContent): string | null {
  const written = [c.subjective, c.objective, c.assessment, c.plan, ...Object.values(c.details ?? {}).filter((v): v is string => typeof v === "string")].some((t) => t.trim().length > 0);
  return written ? null : "Write at least one section before signing.";
}
