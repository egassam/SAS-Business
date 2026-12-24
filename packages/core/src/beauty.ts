import type { Consent } from "./intake.js";

/**
 * Lash, brow, waxing and tanning (owner, 2026-12-24): a form about allergies, skin, medicines and patch tests, with a
 * signed consent, once a year; and a warning, never a block, when a patch test is missing or old.
 */
export interface BeautyItem { id: string; label: string; /** How it reads under "Check before the service". */ flag: string | null }
const i = (id: string, label: string, flag: string | null = label): BeautyItem => ({ id, label, flag });

export const BEAUTY_ALLERGIES: readonly BeautyItem[] = [
  i("adhesive", "Lash glue or other adhesives", "Allergy: lash glue or adhesives"),
  i("dye", "Hair dye, tint or henna", "Allergy: hair dye, tint or henna"),
  i("latex", "Latex", "Allergy: latex"),
  i("wax", "Wax, pine resin or honey", "Allergy: wax, resin or honey"),
  i("fragrance", "Fragrance, essential oils or lotions", "Allergy: fragrance, oils or lotions"),
  i("metal", "Nickel or other metals", "Allergy: metals"),
  i("other", "Something else (please describe below)", "Another allergy (see the form)"),
];
export const BEAUTY_CONDITIONS: readonly BeautyItem[] = [
  i("eczema", "Eczema, psoriasis or dermatitis"),
  i("sensitive", "Very sensitive skin or rosacea"),
  i("broken", "Open cuts, sunburn, a rash or broken skin"),
  i("cold_sores", "Cold sores"),
  i("eye_infection", "Eye infection, stye or pink eye"),
  i("dry_eyes", "Dry eyes or blepharitis"),
  i("eye_surgery", "Eye surgery in the last 6 months"),
  i("contacts", "I wear contact lenses", null),
  i("diabetes", "Diabetes"),
  i("circulation", "Blood clots, varicose veins or a bleeding disorder"),
  i("pregnant", "Pregnant"),
  i("other", "Something else (please describe below)", "Another skin or health condition (see the form)"),
];
export const BEAUTY_MEDICINES: readonly BeautyItem[] = [
  i("isotretinoin", "Isotretinoin (Accutane), now or in the last 6 months", "Isotretinoin (Accutane) in the last 6 months"),
  i("retinoid", "Retinol, tretinoin (Retin-A) or adapalene"),
  i("acids", "Glycolic, salicylic or other peeling products"),
  i("antibiotics", "Antibiotics"),
  i("thinners", "Blood thinners"),
  i("steroids", "Steroid pills or creams"),
  i("chemo", "Chemotherapy or radiation"),
  i("other", "Something else that affects my skin (please describe below)", "Another medicine that affects skin (see the form)"),
];

export interface BeautyIntake {
  allergies: string[];
  allergyDetails: string;
  conditions: string[];
  conditionDetails: string;
  medicines: string[];
  medicineDetails: string;
  /** A bad reaction to a beauty service before. */
  reactedBefore: boolean | null;
  reactionDetails: string;
  patchTest: boolean | null;
  patchTestDate: string;
  patchTestReacted: boolean | null;
  other: string;
  /** Added when it's signed: the exact wording they agreed to. */
  consent?: Consent;
}
export const EMPTY_BEAUTY_INTAKE: BeautyIntake = {
  allergies: [], allergyDetails: "", conditions: [], conditionDetails: "", medicines: [], medicineDetails: "", reactedBefore: null, reactionDetails: "", patchTest: null, patchTestDate: "", patchTestReacted: null, other: "",
};

export const DEFAULT_BEAUTY_CONSENT_TEXT = [
  "I understand that lash, brow, waxing, tinting and tanning services can cause redness, swelling, irritation, lifted skin or an allergic reaction, even if I have had them before without any trouble.",
  "I have answered the questions truthfully and completely, and I will say so before my next visit if my allergies, skin, medicines or health change.",
  "I understand that a patch test helps find an allergy but can't rule one out.",
  "I will speak up right away if I feel burning, stinging or pain. I can ask to stop at any time.",
  "I will follow the aftercare instructions, and see a doctor if I have a serious reaction.",
  "I understand that a service may be changed, refused or stopped if it may not be safe for me.",
].join("\n\n");

const TEXT = 2000;
const LISTS = [["allergies", BEAUTY_ALLERGIES, "allergyDetails"], ["conditions", BEAUTY_CONDITIONS, "conditionDetails"], ["medicines", BEAUTY_MEDICINES, "medicineDetails"]] as const;
const realDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
/** Why a patch test can't have this date, or null. */
export const patchTestDateProblem = (d: string, today: string): string | null => (!realDay(d) || d < "2000-01-01" ? "Enter the date of the patch test." : d > today ? "The patch test can't be in the future." : null);

/** Problems by field, in the client's words, in the order of the form. Empty when it can be signed. */
export function beautyIntakeProblems(f: BeautyIntake, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  for (const [key, items, details] of LISTS) {
    if (f[key].some((x) => !items.some((y) => y.id === x))) p[key] = "Choose from the list.";
    if (f[key].includes("other") && !f[details].trim()) p[details] = key === "allergies" ? "Tell us what you're allergic to." : key === "conditions" ? "Describe the other condition." : "Tell us which medicine or product.";
  }
  if (typeof f.reactedBefore !== "boolean") p.reactedBefore = "Answer yes or no: a bad reaction to a beauty service.";
  else if (f.reactedBefore && !f.reactionDetails.trim()) p.reactionDetails = "Tell us what happened.";
  if (typeof f.patchTest !== "boolean") p.patchTest = "Answer yes or no: a patch test.";
  else if (f.patchTest) {
    const date = patchTestDateProblem(f.patchTestDate, today);
    if (date) p.patchTestDate = date;
    if (typeof f.patchTestReacted !== "boolean") p.patchTestReacted = "Answer yes or no: a reaction to the patch test.";
  }
  for (const k of ["allergyDetails", "conditionDetails", "medicineDetails", "reactionDetails", "other"] as const) if (f[k].length > TEXT) p[k] = `Keep this under ${TEXT} characters.`;
  return p;
}

/** What to look at before the service. */
export const beautyFlags = (f: BeautyIntake): string[] => [
  ...LISTS.flatMap(([key, items]) => items.filter((x) => x.flag && f[key].includes(x.id)).map((x) => x.flag!)),
  ...(f.reactedBefore ? ["Reacted to a beauty service before"] : []),
  ...(f.patchTest && f.patchTestReacted ? ["Reacted to a patch test"] : []),
];

export function cleanBeautyIntake(f: BeautyIntake): BeautyIntake {
  const t = (s: string) => s.trim();
  const only = (items: readonly BeautyItem[], ids: string[]) => items.map((x) => x.id).filter((x) => ids.includes(x));
  return {
    allergies: only(BEAUTY_ALLERGIES, f.allergies), allergyDetails: t(f.allergyDetails), conditions: only(BEAUTY_CONDITIONS, f.conditions), conditionDetails: t(f.conditionDetails),
    medicines: only(BEAUTY_MEDICINES, f.medicines), medicineDetails: t(f.medicineDetails), reactedBefore: f.reactedBefore === true, reactionDetails: f.reactedBefore ? t(f.reactionDetails) : "",
    patchTest: f.patchTest === true, patchTestDate: f.patchTest ? f.patchTestDate : "", patchTestReacted: f.patchTest ? f.patchTestReacted === true : null, other: t(f.other),
  };
}

// ---- Patch tests ---------------------------------------------------------------------------

export interface PatchTest { date: string; reacted: boolean; /** Written down by the business, or from the client's form. */ from: "staff" | "form" }
/** "ok" needs nothing said. Never stops a booking or a visit. */
export type PatchTestStatus = "ok" | "missing" | "old" | "reacted";
export const PATCH_TEST_MONTHS = { min: 1, max: 24, usual: 6 };

/** The last day the patch test counts, `months` after it. */
export function patchTestUntil(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
}
export function patchTestStatus(test: Pick<PatchTest, "date" | "reacted"> | null, months: number, day: string): PatchTestStatus {
  if (!test) return "missing";
  if (test.reacted) return "reacted";
  return day > patchTestUntil(test.date, months) ? "old" : "ok";
}
export const PATCH_TEST_WARNINGS: Record<Exclude<PatchTestStatus, "ok">, string> = {
  missing: "No patch test on record.",
  old: "The last patch test is out of date.",
  reacted: "They reacted to their last patch test.",
};

// ---- Services ------------------------------------------------------------------------------

/** Whether a service is most likely lash, brow, waxing or tanning: the box on the Services screen starts ticked. */
export const looksLikeBeauty = (name: string, specialty: string | null | undefined): boolean =>
  specialty === "lash_brow" || specialty === "waxing" || /\b(lash(es)?|(eye)?brows?|wax(ing)?|sugaring|threading|henna|spray tan(s|ning)?)\b/i.test(name);
/** Whether it most likely needs a patch test first: glue, tint, dye or lifting, not waxing or shaping. */
export const looksLikePatchTest = (name: string): boolean => !/patch test/i.test(name) && /\b(lash(es)?|tint(ing|ed)?|dye|henna|laminat(ion|e|ing)|lift)\b/i.test(name);
