/**
 * Specialties: the kinds of practitioners who can work in a business. Adding one
 * is one click: it brings that specialty's usual services (prices left for the
 * business to set) and says whether its visits use health forms and SOAP notes.
 * The same catalog can later set up a separate business of that type.
 */

export interface SpecialtyService {
  name: string;
  duration: number;
}

export interface Specialty {
  id: string;
  /** The practitioner: "Chiropractor". */
  title: string;
  /** The field: "Chiropractic". */
  field: string;
  icon: string;
  /** Health care: client details are health information; health history and consent forms apply. */
  healthcare: boolean;
  /** Visits are documented with SOAP notes. */
  soapNotes: boolean;
  services: SpecialtyService[];
}

export const SPECIALTIES: readonly Specialty[] = [
  {
    id: "massage",
    title: "Massage therapist",
    field: "Massage therapy",
    icon: "💆",
    healthcare: true,
    soapNotes: true,
    services: [
      { name: "30-minute massage", duration: 30 },
      { name: "60-minute massage", duration: 60 },
      { name: "90-minute massage", duration: 90 },
    ],
  },
  {
    id: "chiropractic",
    title: "Chiropractor",
    field: "Chiropractic",
    icon: "🦴",
    healthcare: true,
    soapNotes: true,
    services: [
      { name: "New patient exam and adjustment", duration: 45 },
      { name: "Chiropractic adjustment", duration: 15 },
      { name: "Adjustment with therapy", duration: 30 },
    ],
  },
  {
    id: "physical_therapy",
    title: "Physical therapist",
    field: "Physical therapy",
    icon: "🏃",
    healthcare: true,
    soapNotes: true,
    services: [
      { name: "Physical therapy evaluation", duration: 60 },
      { name: "Physical therapy session", duration: 45 },
      { name: "Physical therapy re-evaluation", duration: 30 },
    ],
  },
  {
    id: "acupuncture",
    title: "Acupuncturist",
    field: "Acupuncture",
    icon: "📍",
    healthcare: true,
    soapNotes: true,
    services: [
      { name: "Initial acupuncture visit", duration: 90 },
      { name: "Acupuncture follow-up", duration: 60 },
    ],
  },
  {
    id: "personal_training",
    title: "Personal trainer",
    field: "Personal training",
    icon: "🏋️",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Fitness assessment", duration: 45 },
      { name: "Personal training session", duration: 60 },
      { name: "30-minute training session", duration: 30 },
    ],
  },
  {
    id: "hair_stylist",
    title: "Hair stylist",
    field: "Hair",
    icon: "💇",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Haircut", duration: 45 },
      { name: "Men's haircut", duration: 30 },
      { name: "Color", duration: 120 },
      { name: "Blowout", duration: 45 },
    ],
  },
  {
    id: "esthetician",
    title: "Esthetician",
    field: "Skin care",
    icon: "✨",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Facial", duration: 60 },
      { name: "Express facial", duration: 30 },
      { name: "Waxing", duration: 30 },
    ],
  },
  {
    id: "nail_tech",
    title: "Nail technician",
    field: "Nails",
    icon: "💅",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Manicure", duration: 45 },
      { name: "Gel manicure", duration: 60 },
      { name: "Pedicure", duration: 60 },
    ],
  },
  {
    id: "studio_instructor",
    title: "Studio instructor",
    field: "Studio lessons",
    icon: "🧘",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Private lesson", duration: 60 },
      { name: "Trial lesson", duration: 30 },
    ],
  },
  {
    id: "tutor",
    title: "Tutor",
    field: "Tutoring",
    icon: "📚",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "60-minute tutoring lesson", duration: 60 },
      { name: "30-minute tutoring lesson", duration: 30 },
      { name: "First tutoring meeting", duration: 30 },
    ],
  },
  {
    id: "music_teacher",
    title: "Music teacher",
    field: "Music lessons",
    icon: "🎵",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "30-minute music lesson", duration: 30 },
      { name: "45-minute music lesson", duration: 45 },
      { name: "60-minute music lesson", duration: 60 },
    ],
  },
  {
    id: "lash_brow",
    title: "Lash and brow artist",
    field: "Lashes and brows",
    icon: "👁️",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Classic lash set", duration: 120 },
      { name: "Lash fill", duration: 60 },
      { name: "Lash lift and tint", duration: 60 },
      { name: "Brow shaping", duration: 30 },
    ],
  },
  {
    id: "waxing",
    title: "Waxing specialist",
    field: "Waxing",
    icon: "🌿",
    healthcare: false,
    soapNotes: false,
    services: [
      { name: "Brow wax", duration: 15 },
      { name: "Leg wax", duration: 45 },
      { name: "Bikini wax", duration: 30 },
    ],
  },
  {
    id: "other",
    title: "Other provider",
    field: "Other",
    icon: "🧑‍💼",
    healthcare: false,
    soapNotes: false,
    services: [],
  },
];

export const SPECIALTY_IDS = SPECIALTIES.map((s) => s.id);
export const getSpecialty = (id: string | null | undefined): Specialty | undefined => SPECIALTIES.find((s) => s.id === id);

/** The specialty a business type's owner has by default (a massage practice's owner is a massage therapist). */
export const TEMPLATE_SPECIALTY: Record<string, string> = { massage: "massage" };
