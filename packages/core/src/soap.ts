import { MAX_DIAGNOSES, isDiagnosisCode, isProcedureCode } from "./insurance.js";
import type { NoteBilling } from "./insurance-intake.js";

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

/** A body area's name, like "Left knee". */
export const regionLabel = (id: string): string => BODY_REGIONS.find((r) => r.id === id)?.label ?? id;

// ---- Body map marks and drawing (owner, 2026-12-20) ---------------------------------------
/** What was found at a spot. The client marks only pain, tension and numbness on the intake form. */
export const MARK_KINDS = ["pain", "tension", "trigger", "numbness"] as const;
/** Past injuries and surgeries are marked only on the personal training intake form (owner, 2026-12-23). */
export const ALL_MARK_KINDS = [...MARK_KINDS, "injury", "surgery"] as const;
export type MarkKind = (typeof ALL_MARK_KINDS)[number];
export const MARK_LABELS: Record<MarkKind, string> = { pain: "Pain", tension: "Tension or knot", trigger: "Trigger point", numbness: "Numbness or tingling", injury: "Past injury", surgery: "Surgery" };
export const CLIENT_MARK_KINDS: readonly MarkKind[] = ["pain", "tension", "numbness"];
/** The drawing's size (both figures side by side): marks and lines are stored in these units. */
export const BODY_MAP_WIDTH = 220;
export const BODY_MAP_HEIGHT = 224;
export interface BodyMark {
  region: string;
  kind: MarkKind;
  /** A short note about this spot. */
  note?: string;
  /** Where it was tapped on the drawing; marks added from the list sit in the middle of their area. */
  x?: number;
  y?: number;
}
/** One freehand line, as points on the drawing. */
export type BodyStroke = Array<[number, number]>;
export const MAX_MARKS = 60;
export const MAX_MARK_NOTE = 200;
export const MAX_STROKES = 40;
export const MAX_STROKE_POINTS = 400;

/** A plain-language problem with marks (and lines), or null. `kinds` limits which kinds are allowed. */
export function bodyMapProblem(marks: unknown, strokes: unknown = [], kinds: readonly MarkKind[] = MARK_KINDS): string | null {
  const inside = (x: unknown, max: number) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max;
  if (!Array.isArray(marks) || marks.length > MAX_MARKS) return `Up to ${MAX_MARKS} marks.`;
  for (const m of marks as BodyMark[]) {
    if (!m || typeof m !== "object" || !BODY_REGIONS.some((r) => r.id === m.region)) return "Unknown body area.";
    if (!kinds.includes(m.kind)) return "Unknown kind of mark.";
    if (m.note !== undefined && (typeof m.note !== "string" || m.note.length > MAX_MARK_NOTE)) return `A mark's note can be up to ${MAX_MARK_NOTE} characters.`;
    if ((m.x !== undefined || m.y !== undefined) && !(inside(m.x, BODY_MAP_WIDTH) && inside(m.y, BODY_MAP_HEIGHT))) return "A mark is off the drawing.";
  }
  if (!Array.isArray(strokes) || strokes.length > MAX_STROKES) return `Up to ${MAX_STROKES} lines in the drawing.`;
  for (const line of strokes as unknown[]) {
    if (!Array.isArray(line) || line.length < 1 || line.length > MAX_STROKE_POINTS) return "A line in the drawing is too long.";
    for (const p of line) if (!Array.isArray(p) || p.length !== 2 || !inside(p[0], BODY_MAP_WIDTH) || !inside(p[1], BODY_MAP_HEIGHT)) return "A line is off the drawing.";
  }
  return null;
}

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

export interface SoapContent {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  areas: string[];
  pressure: (typeof PRESSURES)[number] | "";
  techniques: string[];
  painBefore: number | null;
  painAfter: number | null;
  /** Which specialty's note this is; missing means massage (every note before 2026-12-14). */
  template?: SoapTemplateId;
  /** The specialty's own fields (see SOAP_TEMPLATES), by field id. */
  extra?: Record<string, string | string[]>;
  /** What was found where (2026-12-20; missing on older notes). */
  marks?: BodyMark[];
  /** Freehand lines drawn on the body map. */
  strokes?: BodyStroke[];
  /**
   * Written parts still exactly as copied from the last visit's note (2026-12-20): "subjective",
   * "objective", "assessment", "plan" or "extra.<field id>". Signing warns while any are left; cleared on signing.
   */
  copied?: string[];
  /** Picked for the insurance claim (2026-12-22); signing makes the draft claim. */
  billing?: NoteBilling;
  /** The client's health history this note was filled in from when it was started (2026-12-22). Set by the server. */
  fromForm?: FromForm;
}
export interface FromForm {
  date: string;
  /** The client's own words, as put in Subjective; "" when they wrote none. */
  text: string;
}

// ---- SOAP templates for other specialties (owner, 2026-12-14) ----------------------------
// Chiropractic, physical therapy and acupuncture get their own fields. A note's template is
// the specialty of the provider who starts it; massage notes are unchanged.

export type SoapTemplateId = "massage" | "chiropractic" | "physical_therapy" | "acupuncture";

export interface SoapTemplateField {
  id: string;
  label: string;
  hint?: string;
  /** "text": a box to write in; "short": one line; "checks": pick any from options. */
  kind: "text" | "short" | "checks";
  options?: readonly string[];
}

export interface SoapTemplate {
  id: SoapTemplateId;
  title: string;
  /** What each SOAP section is for, in this specialty. */
  hints: { subjective: string; objective: string; assessment: string; plan: string };
  /** Massage only: pressure and massage techniques. */
  massageDetails: boolean;
  fields: readonly SoapTemplateField[];
}

const SPINE = [
  ...Array.from({ length: 7 }, (_, i) => `C${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `T${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `L${i + 1}`),
  "Sacrum",
  "Left SI joint",
  "Right SI joint",
  "Pelvis",
] as const;

export const SOAP_TEMPLATES: Record<SoapTemplateId, SoapTemplate> = {
  massage: {
    id: "massage",
    title: "Massage therapy",
    hints: {
      subjective: "What the client tells you: concerns, pain, history, goals for today.",
      objective: "What you observe and find: posture, range of motion, tension, trigger points.",
      assessment: "Your view of the findings and how the client responded.",
      plan: "Next steps: frequency, homework, stretches, referrals.",
    },
    massageDetails: true,
    fields: [],
  },
  chiropractic: {
    id: "chiropractic",
    title: "Chiropractic",
    hints: {
      subjective: "Chief complaint, onset, what makes it better or worse, changes since the last visit.",
      objective: "Posture, palpation, range of motion, orthopedic and neurological findings.",
      assessment: "Findings (for example subluxation levels), progress and response to care.",
      plan: "Treatment frequency, home care, exercises, referrals and re-exam date.",
    },
    massageDetails: false,
    fields: [
      { id: "segments", label: "Segments adjusted", kind: "checks", options: SPINE },
      { id: "techniques", label: "Adjusting techniques", kind: "checks", options: ["Diversified", "Activator", "Gonstead", "Thompson drop table", "Flexion-distraction", "Instrument-assisted", "Extremity adjusting", "Soft tissue work"] },
      { id: "extremities", label: "Extremities adjusted (optional)", kind: "short", hint: "For example left shoulder, right ankle." },
      { id: "rom", label: "Range of motion", kind: "text", hint: "For example cervical rotation left 60°, right 45°." },
      { id: "tests", label: "Orthopedic and neurological tests", kind: "text" },
      { id: "homeCare", label: "Home care given", kind: "text", hint: "Ice or heat, stretches, exercises." },
    ],
  },
  physical_therapy: {
    id: "physical_therapy",
    title: "Physical therapy",
    hints: {
      subjective: "Reported pain, function, how home exercises went, changes since the last visit.",
      objective: "Measurements: range of motion, strength, special tests, gait and balance.",
      assessment: "Progress toward goals, tolerance of treatment, limits that remain.",
      plan: "Frequency and duration, next steps, home exercise changes.",
    },
    massageDetails: false,
    fields: [
      { id: "rom", label: "Range of motion (degrees)", kind: "text", hint: "For example right knee flexion 95° active, 105° passive." },
      { id: "strength", label: "Strength (manual muscle test, 0 to 5)", kind: "text", hint: "For example right hip abduction 4-/5." },
      { id: "specialTests", label: "Special tests", kind: "text" },
      { id: "interventions", label: "Treatment given", kind: "checks", options: ["Therapeutic exercise", "Manual therapy", "Neuromuscular re-education", "Gait training", "Balance training", "Therapeutic activities", "Dry needling", "Electrical stimulation", "Ultrasound", "Heat", "Ice", "Taping", "Traction"] },
      { id: "homeProgram", label: "Home exercise program", kind: "text", hint: "Exercises, sets, reps and how often." },
      { id: "goals", label: "Goals and progress", kind: "text", hint: "Short- and long-term goals, met or not yet." },
    ],
  },
  acupuncture: {
    id: "acupuncture",
    title: "Acupuncture",
    hints: {
      subjective: "Main complaint, sleep, digestion, energy, mood and changes since the last visit.",
      objective: "Tongue and pulse (below), and what you observe and palpate.",
      assessment: "Pattern diagnosis and treatment principle.",
      plan: "Points for next time, frequency, herbs or lifestyle advice.",
    },
    massageDetails: false,
    fields: [
      { id: "tongue", label: "Tongue", kind: "short" },
      { id: "pulse", label: "Pulse", kind: "short" },
      { id: "pattern", label: "Pattern (TCM diagnosis)", kind: "short" },
      { id: "points", label: "Points used", kind: "text", hint: "For example LI4, ST36 both sides, SP6 left." },
      { id: "methods", label: "Methods", kind: "checks", options: ["Needling", "Electro-acupuncture", "Moxibustion", "Cupping", "Gua sha", "Ear points", "Herbal advice"] },
      { id: "retention", label: "Needle retention (minutes)", kind: "short" },
    ],
  },
};

/** The template for a provider's specialty (massage for anyone else). */
export function soapTemplateFor(specialty: string | null | undefined): SoapTemplateId {
  return specialty === "chiropractic" || specialty === "physical_therapy" || specialty === "acupuncture" ? specialty : "massage";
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
  const mapProblem = bodyMapProblem(c.marks ?? [], c.strokes ?? []);
  if (mapProblem) return mapProblem;
  const t = SOAP_TEMPLATES[c.template ?? "massage"];
  if (!t) return "Unknown note type.";
  for (const [k, v] of Object.entries(c.extra ?? {})) {
    const f = t.fields.find((x) => x.id === k);
    if (!f) return "Unknown note field.";
    if (f.kind === "checks") {
      if (!Array.isArray(v) || v.some((x) => !f.options!.includes(x))) return `${f.label}: choose from the list.`;
    } else if (typeof v !== "string" || v.length > (f.kind === "short" ? 300 : MAX_TEXT)) return `${f.label} is too long.`;
  }
  if (!Array.isArray(c.techniques) || c.techniques.length > 30 || c.techniques.some((t) => typeof t !== "string" || t.length > 60)) {
    return "Techniques could not be saved.";
  }
  for (const p of [c.painBefore, c.painAfter]) {
    if (p !== null && (!Number.isInteger(p) || p < 0 || p > 10)) return "Pain is rated from 0 to 10.";
  }
  if (c.billing) {
    const { diagnoses: d, services: s } = c.billing;
    if (d.length > MAX_DIAGNOSES || new Set(d).size !== d.length || d.some((x) => !isDiagnosisCode(x))) return "Check the diagnosis codes, like M54.50.";
    if (new Set(s.map((x) => x.id)).size !== s.length || s.some((x) => !isProcedureCode(x.code))) return "Check the services for the claim.";
  }
  if (c.copied !== undefined) {
    const known = writtenParts(c.template ?? "massage").map((x) => x.key);
    if (!Array.isArray(c.copied) || c.copied.length > known.length || c.copied.some((k) => !known.includes(k))) return "Unknown copied part.";
  }
  return null;
}

// ---- Filled in from the client's form (owner, 2026-12-22) --------------------------------------

const sameSpot = (a: BodyMark, b: BodyMark) => a.region === b.region && a.kind === b.kind && a.x === b.x && a.y === b.y;
/** Marks with more added, leaving out ones already there and any past the limit. */
export function addMarks(marks: readonly BodyMark[], more: readonly BodyMark[]): BodyMark[] {
  const out = marks.map((m) => ({ ...m }));
  for (const m of more) if (out.length < MAX_MARKS && !out.some((x) => sameSpot(x, m))) out.push({ ...m });
  return out;
}
export const hasMarks = (marks: readonly BodyMark[], wanted: readonly BodyMark[]): boolean => wanted.every((w) => marks.some((m) => sameSpot(m, w)));

/** The client's words for the Subjective part, saying where they came from; "" when they wrote none. */
export function clientWords(form: { reason?: string; painAreas?: string }, date: string): string {
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const lines = [
    form.reason?.trim() && `What brings them in: ${form.reason.trim()}`,
    form.painAreas?.trim() && `Areas of pain or tension: ${form.painAreas.trim()}`,
  ].filter(Boolean);
  return lines.length ? [`From the client's form, ${day}:`, ...lines].join("\n") : "";
}

/** A new note with the client's marks on the map and their words in Subjective. Null when the form has neither. */
export function fillFromForm(note: SoapContent, form: { reason?: string; painAreas?: string; painMarks?: BodyMark[] }, date: string): SoapContent | null {
  const text = clientWords(form, date);
  const marks = form.painMarks ?? [];
  if (!text && !marks.length) return null;
  return { ...note, subjective: text, ...(marks.length ? { marks: addMarks([], marks) } : {}), fromForm: { date, text } };
}

/**
 * Whether a form is new since an earlier note, so its marks belong on the next one. By day for a visit's
 * note (it may be written days later); on the same day, or for a note without a visit, by the time.
 */
export function formIsNewSince(form: { signedDate: string; signedAt: Date }, note: { visitDate: string | null; createdAt: Date }): boolean {
  if (note.visitDate && form.signedDate !== note.visitDate) return form.signedDate > note.visitDate;
  return form.signedAt > note.createdAt;
}

// ---- Start from the last visit's note (owner, 2026-12-20) ------------------------------------
const SOAP_SECTION_LABELS = { subjective: "Subjective", objective: "Objective", assessment: "Assessment", plan: "Plan" } as const;

/** The written parts of a note of this specialty: the four sections, then its own text fields. */
export function writtenParts(template: SoapTemplateId): Array<{ key: string; label: string }> {
  const t = SOAP_TEMPLATES[template];
  return [
    ...Object.entries(SOAP_SECTION_LABELS).map(([key, label]) => ({ key, label })),
    ...(t?.fields ?? []).filter((f) => f.kind !== "checks").map((f) => ({ key: `extra.${f.id}`, label: f.label })),
  ];
}

/** A written part's text ("" when empty). */
export function writtenText(c: SoapContent, key: string): string {
  if (key.startsWith("extra.")) {
    const v = c.extra?.[key.slice(6)];
    return typeof v === "string" ? v : "";
  }
  return (c as unknown as Record<string, string>)[key] ?? "";
}

/**
 * Today's note filled in from the last visit's: written parts, areas, techniques, pressure, the
 * specialty's tick boxes and the body map. Pain numbers are today's own and stay as they are.
 * Written parts that carry text are listed in `copied` until changed. What was filled in from the
 * client's new form stays: their words first, and their marks with last visit's (owner, 2026-12-22).
 */
export function startFromLastNote(last: SoapContent, today: SoapContent): SoapContent {
  const out: SoapContent = {
    ...today,
    subjective: last.subjective,
    objective: last.objective,
    assessment: last.assessment,
    plan: last.plan,
    areas: [...last.areas],
    pressure: last.pressure,
    techniques: [...last.techniques],
  };
  if (last.extra && Object.keys(last.extra).length) out.extra = { ...last.extra };
  else delete out.extra;
  const words = today.fromForm?.text;
  if (words && today.subjective.includes(words)) out.subjective = [words, last.subjective].filter((t) => t.trim()).join("\n\n").slice(0, MAX_TEXT);
  const marks = addMarks(last.marks ?? [], today.fromForm ? today.marks ?? [] : []);
  if (marks.length) out.marks = marks;
  else delete out.marks;
  if (last.strokes?.length) out.strokes = last.strokes.map((l) => l.map(([x, y]) => [x, y] as [number, number]));
  else delete out.strokes;
  // The diagnoses usually stay; what was done is picked each time.
  const diagnoses = today.billing?.diagnoses.length ? today.billing.diagnoses : last.billing?.diagnoses ?? [];
  if (diagnoses.length) out.billing = { diagnoses: [...diagnoses], services: today.billing?.services ?? [] };
  const copied = writtenParts(today.template ?? "massage").filter((p) => writtenText(last, p.key).trim()).map((p) => p.key);
  if (copied.length) out.copied = copied;
  else delete out.copied;
  return out;
}

/** The labels of written parts still as copied from the last visit. */
export function stillCopied(c: SoapContent): string[] {
  const parts = writtenParts(c.template ?? "massage");
  return (c.copied ?? []).map((k) => parts.find((p) => p.key === k)?.label).filter((l): l is string => !!l);
}

/** A signed note needs at least something written in it. */
export function readyToSign(c: SoapContent): string | null {
  const written = [c.subjective, c.objective, c.assessment, c.plan, ...Object.values(c.extra ?? {}).filter((v): v is string => typeof v === "string")].some((t) => t.trim().length > 0);
  if (!written) return "Write at least one section before signing.";
  // The client's own words alone aren't the provider's note.
  const own = [c.subjective.replace(c.fromForm?.text || "\0", ""), c.objective, c.assessment, c.plan, ...Object.values(c.extra ?? {}).filter((v): v is string => typeof v === "string")].some((t) => t.trim().length > 0);
  return own ? null : "So far this note has only the client's own words from their form. Write at least one section before signing.";
}
