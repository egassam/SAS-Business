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
  return null;
}

/** A signed note needs at least something written in it. */
export function readyToSign(c: SoapContent): string | null {
  const written = [c.subjective, c.objective, c.assessment, c.plan].some((t) => t.trim().length > 0);
  return written ? null : "Write at least one section before signing.";
}
