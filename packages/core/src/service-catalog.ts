/**
 * Suggested services: a ready-made list to pick from when adding a service, so a
 * business doesn't have to type the usual ones. Every suggestion can be renamed,
 * and anyone can still make their own. Groups for a specialty set "who does it".
 */
import { getBusinessKind } from "./business-kinds.js";
import { SPECIALTIES, getSpecialty, type Specialty, type SpecialtyService } from "./specialties.js";

export interface ServiceGroup {
  id: string;
  title: string;
  /** Set when the group is a specialty's: services from it are done by that kind of person. */
  specialty: string | null;
  services: SpecialtyService[];
}

const s = (name: string, duration: number): SpecialtyService => ({ name, duration });

/** More ideas per specialty, on top of the usual services the specialty brings in one click. */
const SPECIALTY_EXTRAS: Record<string, SpecialtyService[]> = {
  massage: [
    s("120-minute massage", 120),
    s("Swedish massage", 60),
    s("60-minute deep tissue massage", 60),
    s("90-minute deep tissue massage", 90),
    s("Hot stone massage", 90),
    s("Prenatal massage", 60),
    s("Sports massage", 60),
    s("Lymphatic drainage massage", 60),
    s("Myofascial release", 60),
    s("Trigger point therapy", 60),
    s("Reflexology", 30),
    s("Couples massage", 60),
    s("Chair massage", 15),
    s("Cupping (add-on)", 15),
    s("Aromatherapy (add-on)", 15),
  ],
  chiropractic: [
    s("Re-examination", 30),
    s("Spinal decompression", 30),
    s("Extremity adjustment", 15),
    s("Pediatric adjustment", 15),
    s("Consultation", 30),
  ],
  physical_therapy: [
    s("Manual therapy", 30),
    s("Dry needling", 30),
    s("Post-surgery rehabilitation", 60),
    s("Balance and fall prevention", 45),
    s("Sports injury rehabilitation", 45),
  ],
  acupuncture: [
    s("Cupping", 30),
    s("Gua sha", 30),
    s("Ear acupuncture", 30),
    s("Acupressure", 45),
    s("Herbal consultation", 30),
  ],
  personal_training: [
    s("Partner training session", 60),
    s("Small group training", 60),
    s("Stretching session", 30),
    s("Nutrition coaching", 45),
  ],
  hair_stylist: [
    s("Children's haircut", 30),
    s("Root touch-up", 90),
    s("Partial highlights", 90),
    s("Full highlights", 150),
    s("Balayage", 180),
    s("Toner or gloss", 30),
    s("Deep conditioning treatment", 30),
    s("Keratin treatment", 150),
    s("Special occasion updo", 60),
    s("Beard trim", 15),
    s("Haircut and beard trim", 45),
  ],
  esthetician: [
    s("Acne facial", 60),
    s("Chemical peel", 45),
    s("Microdermabrasion", 45),
    s("Dermaplaning", 45),
    s("Eyebrow wax", 15),
    s("Lip wax", 10),
    s("Brazilian wax", 30),
    s("Brow tint", 15),
    s("Lash lift", 60),
    s("Lash extensions, full set", 120),
    s("Lash extensions, fill", 60),
  ],
  studio_instructor: [s("Partner lesson", 60), s("Birthday party", 90)],
  tutor: [s("Math tutoring", 60), s("Reading tutoring", 60), s("Test prep", 90), s("Homework help", 60), s("Online tutoring lesson", 60)],
  music_teacher: [s("30-minute piano lesson", 30), s("30-minute guitar lesson", 30), s("30-minute violin lesson", 30), s("30-minute drum lesson", 30), s("30-minute voice lesson", 30), s("Trial music lesson", 30)],
  lash_brow: [s("Hybrid lash set", 150), s("Volume lash set", 180), s("Lash removal", 30), s("Lash lift", 45), s("Lash tint", 20), s("Brow lamination", 45), s("Brow tint", 20), s("Brow threading", 15), s("Henna brows", 45), s("Patch test", 15)],
  waxing: [s("Brazilian wax", 45), s("Underarm wax", 15), s("Lip wax", 10), s("Full face wax", 30), s("Back wax", 30), s("Arm wax", 30), s("Sugaring", 45)],
  nail_tech: [
    s("Gel pedicure", 75),
    s("Acrylic full set", 90),
    s("Acrylic fill", 60),
    s("Dip powder manicure", 60),
    s("Polish change", 15),
    s("Gel removal", 15),
    s("Nail art (add-on)", 15),
  ],
};

/** Groups that are not a team specialty (anyone can do them). */
const OTHER_GROUPS: ServiceGroup[] = [
  {
    id: "medical",
    title: "Medical visits",
    specialty: null,
    services: [s("New patient visit", 60), s("Follow-up visit", 30), s("Annual physical", 45), s("Sick visit", 20), s("Procedure visit", 60), s("Consultation", 30)],
  },
  {
    id: "dental",
    title: "Dental visits",
    specialty: null,
    services: [s("New patient exam and cleaning", 90), s("Cleaning and exam", 60), s("Emergency exam", 30), s("Filling", 60), s("Crown preparation", 90), s("Teeth whitening", 60)],
  },
  {
    id: "wellness",
    title: "Wellness",
    specialty: null,
    services: [s("Private yoga session", 60), s("Private Pilates session", 60), s("Nutrition consultation", 60), s("Health coaching session", 45), s("Meditation session", 30)],
  },
  { id: "yoga", title: "Yoga", specialty: null, services: [s("Private yoga lesson", 60), s("Partner yoga lesson", 60), s("Yoga workshop", 120)] },
  { id: "pilates", title: "Pilates", specialty: null, services: [s("Private Pilates lesson", 55), s("Partner Pilates lesson", 55), s("Reformer introduction", 55)] },
  { id: "dance", title: "Dance", specialty: null, services: [s("Private dance lesson", 45), s("Wedding dance lesson", 60), s("Choreography session", 60)] },
  { id: "martial_arts", title: "Martial arts", specialty: null, services: [s("Private martial arts lesson", 45), s("Trial martial arts lesson", 30), s("Belt test", 60)] },
  { id: "gymnastics", title: "Gymnastics and cheer", specialty: null, services: [s("Private tumbling lesson", 45), s("Skills evaluation", 30)] },
  { id: "voice", title: "Voice lessons", specialty: null, services: [s("30-minute voice lesson", 30), s("60-minute voice lesson", 60), s("Audition preparation", 60)] },
  { id: "language", title: "Language lessons", specialty: null, services: [s("Language lesson", 60), s("Conversation practice lesson", 45)] },
  { id: "art", title: "Art lessons", specialty: null, services: [s("Drawing lesson", 60), s("Painting lesson", 90)] },
  { id: "spray_tan", title: "Spray tanning", specialty: null, services: [s("Full body spray tan", 30), s("Express spray tan", 30), s("Spray tan party", 120)] },
  { id: "barber", title: "Barber", specialty: null, services: [s("Men's haircut", 30), s("Children's haircut", 30), s("Haircut and beard trim", 45), s("Beard trim", 15), s("Hot towel shave", 30)] },
  {
    id: "home_services",
    title: "Home and professional services",
    specialty: null,
    services: [s("Free estimate", 30), s("Consultation", 60), s("Repair visit", 60), s("House cleaning", 120), s("Deep cleaning", 240), s("Lesson", 60), s("Tutoring session", 60), s("Photo session", 60)],
  },
  {
    id: "general",
    title: "General",
    specialty: null,
    services: [s("Consultation", 30), s("Appointment", 60), s("Follow-up", 30)],
  },
];

export const SERVICE_GROUPS: readonly ServiceGroup[] = [
  ...SPECIALTIES.filter((x) => x.services.length || SPECIALTY_EXTRAS[x.id]).map((x) => ({
    id: x.id,
    title: x.field,
    specialty: x.id,
    services: [...x.services, ...(SPECIALTY_EXTRAS[x.id] ?? [])],
  })),
  ...OTHER_GROUPS,
];

/** The groups for each business type: only what that kind of business does. Other kinds appear once someone of that kind joins the team. */
const TEMPLATE_GROUPS: Record<string, string[]> = {
  massage: ["massage"],
  medical: ["medical", "dental"],
  wellness: ["wellness", "personal_training"],
  studio: ["studio_instructor", "yoga", "pilates", "dance", "martial_arts", "gymnastics"],
  lessons: ["tutor", "music_teacher", "language", "art"],
  beauty: ["lash_brow", "waxing", "spray_tan"],
  salon: ["hair_stylist", "esthetician", "nail_tech"],
  services: ["home_services"],
  restaurant: ["general"],
  retail: ["general"],
  other: ["general"],
};

/**
 * Suggested services for a business: its own type's groups, then the groups of the
 * specialties of people on its team (a massage practice sees chiropractic only once
 * a chiropractor joins). A kind chosen at sign-up (a karate studio) comes first in place of the type's whole list. Nothing else is shown.
 */
export function suggestedServiceGroups(templateId: string, teamSpecialties: readonly string[] = [], kindId?: string | null): ServiceGroup[] {
  const ids: string[] = [];
  for (const id of [...(getBusinessKind(kindId)?.groups ?? TEMPLATE_GROUPS[templateId] ?? ["general"]), ...teamSpecialties]) {
    if (!ids.includes(id) && SERVICE_GROUPS.some((g) => g.id === id)) ids.push(id);
  }
  return ids.map((id) => SERVICE_GROUPS.find((g) => g.id === id)!);
}

/**
 * The "who does it" choices for a business: the specialties of people on its team,
 * plus any a service already uses (so an existing setting is never hidden).
 */
export function teamSpecialtyChoices(teamSpecialties: readonly string[], alsoInclude: readonly (string | null | undefined)[] = []): Specialty[] {
  const ids = new Set([...teamSpecialties, ...alsoInclude].filter((x): x is string => !!x));
  return SPECIALTIES.filter((x) => ids.has(x.id));
}
