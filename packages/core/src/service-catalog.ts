/**
 * Suggested services: a ready-made list to pick from when adding a service, so a
 * business doesn't have to type the usual ones. Every suggestion can be renamed,
 * and anyone can still make their own. Groups for a specialty set "who does it".
 */
import { SPECIALTIES, getSpecialty, type SpecialtyService } from "./specialties.js";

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

/** The groups that fit each business type, most likely first. */
const TEMPLATE_GROUPS: Record<string, string[]> = {
  massage: ["massage"],
  medical: ["medical", "dental", "chiropractic", "physical_therapy", "acupuncture"],
  wellness: ["wellness", "personal_training", "massage", "acupuncture"],
  salon: ["hair_stylist", "esthetician", "nail_tech", "massage"],
  services: ["home_services"],
  restaurant: ["general"],
  retail: ["general"],
  other: ["general"],
};

/**
 * Suggested services for a business, split into the groups that fit it (its type,
 * then the specialties of people on its team) and every other group as more ideas.
 */
export function suggestedServiceGroups(templateId: string, teamSpecialties: readonly string[] = []): { yours: ServiceGroup[]; more: ServiceGroup[] } {
  const ids: string[] = [];
  for (const id of [...(TEMPLATE_GROUPS[templateId] ?? ["general"]), ...teamSpecialties]) {
    if (!ids.includes(id) && SERVICE_GROUPS.some((g) => g.id === id)) ids.push(id);
  }
  const yours = ids.map((id) => SERVICE_GROUPS.find((g) => g.id === id)!);
  const more = SERVICE_GROUPS.filter((g) => !ids.includes(g.id));
  return { yours, more };
}

/** The suggestion's "who does it", checked against the catalog (a specialty id or null). */
export const serviceGroupSpecialty = (groupId: string): string | null => {
  const g = SERVICE_GROUPS.find((x) => x.id === groupId);
  return g?.specialty && getSpecialty(g.specialty) ? g.specialty : null;
};
