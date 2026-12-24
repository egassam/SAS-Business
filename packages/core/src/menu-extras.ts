import type { ModuleId } from "./modules.js";
import type { BusinessTemplate } from "./templates.js";

/**
 * The kinds of business the app's parts belong to (owner, 2026-12-24: "organize everything into the correct business
 * type module"). More, Modules lists every tool and part under one of these, and the More menu uses the same names.
 */
export type PartKind = "every" | "health" | "fitness" | "lessons" | "beauty" | "services" | "software";
export const PART_KINDS: ReadonlyArray<{ id: PartKind; name: string; hint: string }> = [
  { id: "every", name: "Every business", hint: "Booking, selling, marketing and the books." },
  { id: "health", name: "Health care", hint: "Massage, chiropractic, physical therapy, acupuncture, medical and dental." },
  { id: "fitness", name: "Gyms and studios", hint: "Gyms, personal trainers, and yoga, dance and martial arts studios." },
  { id: "lessons", name: "Tutoring and lessons", hint: "Tutors, and music, language and art teachers." },
  { id: "beauty", name: "Lash, brow and waxing", hint: "Lashes, brows, waxing, sugaring and spray tans." },
  { id: "services", name: "Home and professional services", hint: "Cleaners, lawn care, handypeople, consultants and photographers." },
  { id: "software", name: "Software company", hint: "Apps sold by subscription." },
];

/** Which kind of business each tool belongs to. */
export const MODULE_KIND: Record<ModuleId, PartKind> = { scheduling: "every", marketing: "every", pos: "every", retention: "every", accounting: "every", software: "software" };

/**
 * Parts a business can turn off when it doesn't use them (the ideas list, 2026-12-18: "Hide what a business doesn't
 * use"). They sit beside the tools (modules) on More, Modules. Off hides the screens and stops asking clients for the
 * health forms; saved data, signed forms, notes and links clients already have keep working. Kept as what's OFF, so a
 * part added later shows for everyone.
 */
export const MENU_EXTRA_IDS = ["memberships", "classes", "check_in", "workouts", "training", "levels", "lessons", "beauty", "job_addresses", "estimates", "intake", "soap", "statements", "insurance", "email"] as const;
export type MenuExtraId = (typeof MENU_EXTRA_IDS)[number];

export interface MenuExtra {
  id: MenuExtraId;
  kind: PartKind;
  name: string;
  summary: string;
  icon: string;
  /** The screen it shows in the More menu (none: it's on the client, visit and service screens). */
  path?: string;
}

export const MENU_EXTRAS: MenuExtra[] = [
  { id: "memberships", kind: "fitness", name: "Memberships", summary: "Gym and studio memberships with dues, freezing and member cards.", icon: "🎟️", path: "/memberships" },
  { id: "classes", kind: "fitness", name: "Group classes", summary: "A weekly class schedule with booking, waitlists and class packs.", icon: "🧘", path: "/classes" },
  { id: "check_in", kind: "fitness", name: "Check in members", summary: "Scan a member's card at the front desk and count the visit.", icon: "✅", path: "/check-in" },
  { id: "workouts", kind: "fitness", name: "Workouts", summary: "QR codes on your machines, members logging sets on their phones, and trainers' clients.", icon: "🏋️", path: "/workouts" },
  { id: "training", kind: "fitness", name: "Personal training forms", summary: "Mark a service as personal training: the client's training form and consent, and the trainer's form after each visit. Services already marked keep them.", icon: "💪" },
  { id: "levels", kind: "fitness", name: "Levels or belts", summary: "Your own list of belts or levels, and which one each student has.", icon: "🥋", path: "/levels" },
  { id: "lessons", kind: "lessons", name: "Lessons", summary: "Parents and their students, attendance, a note and practice after each lesson, and make-up lessons owed.", icon: "🎓", path: "/lessons" },
  { id: "beauty", kind: "beauty", name: "Beauty form and patch tests", summary: "A yearly form about allergies, skin and medicines with a signed consent, and a warning when a patch test is missing or old.", icon: "👁️", path: "/beauty" },
  { id: "job_addresses", kind: "services", name: "Job addresses", summary: "Where the work is done: each client's addresses, directions from the visit, and the address asked for when booking online.", icon: "📍" },
  { id: "estimates", kind: "services", name: "Estimates", summary: "Send a price for a job. The client approves it online, pays a deposit if you ask for one, and you book the job or make the invoice.", icon: "🧮", path: "/estimates" },
  { id: "intake", kind: "health", name: "Intake forms", summary: "Health history and consent forms clients fill in before a visit. Off: clients aren't asked for them. Forms already signed are kept.", icon: "📋", path: "/intake-settings" },
  { id: "soap", kind: "health", name: "SOAP notes", summary: "The provider's note after each visit, and Notes to finish. Notes already written always show.", icon: "📝" },
  { id: "statements", kind: "health", name: "Statements for insurance", summary: "Statements clients make in the client portal to send to their own insurance.", icon: "🗒️", path: "/statement-settings" },
  { id: "insurance", kind: "health", name: "Insurance billing", summary: "Bill health, auto and workers' comp insurance on paper CMS-1500 claims, and follow what they pay. Only shows where HIPAA applies.", icon: "🩺", path: "/insurance" },
  { id: "email", kind: "every", name: "Email and reminders", summary: "Your own email for confirmations and reminders. Turning this off hides the settings; emails already set up keep going.", icon: "✉️", path: "/email" },
];

/** The health parts someone starts with when a health provider joins, or when HIPAA is set to Yes. */
export const HEALTH_PARTS: readonly MenuExtraId[] = ["intake", "soap", "statements"];
/** Parts for one kind of business, off unless its type uses them. */
const OWN_PARTS: readonly MenuExtraId[] = MENU_EXTRAS.filter((e) => ["fitness", "lessons", "beauty", "services"].includes(e.kind)).map((e) => e.id);
const GYM: readonly MenuExtraId[] = ["memberships", "classes", "check_in", "workouts", "training"];
const USES: Record<string, readonly MenuExtraId[]> = { wellness: GYM, other: GYM, studio: ["memberships", "classes", "check_in", "levels"], lessons: ["lessons"], beauty: ["beauty"], services: ["job_addresses", "estimates"] };


/** What starts off for a new business of this type. */
export function defaultMenuOff(template: Pick<BusinessTemplate, "id" | "healthcare">): MenuExtraId[] {
  const uses = USES[template.id] ?? [];
  return [...OWN_PARTS.filter((p) => !uses.includes(p)), ...(template.healthcare ? [] : HEALTH_PARTS), "insurance"];
}

/** Whether a screen is hidden from the menu because its part is off. */
export const hiddenByMenuOff = (path: string, off: readonly string[]): boolean => MENU_EXTRAS.some((e) => e.path === path && off.includes(e.id));
