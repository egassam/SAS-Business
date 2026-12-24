import { TEMPLATES } from "./templates.js";

/**
 * The individual kinds of business shown at sign-up, under each type's heading (owner, 2026-12-24: "broken down so the
 * person can see the individual business types under the headings", since people don't know how they're grouped). The
 * type decides the tools and wording; the kind only picks the suggested services.
 */
export interface BusinessKind {
  id: string;
  /** The type (template) it belongs to. */
  template: string;
  name: string;
  /** Other words people may search for. */
  words?: string;
  /** Suggested services on the Services screen (service groups). Left out: the type's own. */
  groups?: string[];
}

const k = (template: string, id: string, name: string, words = "", more: Pick<BusinessKind, "groups"> = {}): BusinessKind => ({ id, template, name, ...(words ? { words } : {}), ...more });

export const BUSINESS_KINDS: readonly BusinessKind[] = [
  k("massage", "massage_therapy", "Massage therapy", "bodywork masseuse spa reflexology"),
  k("medical", "medical_office", "Medical office", "doctor physician clinic nurse", { groups: ["medical"] }),
  k("medical", "dental_office", "Dental office", "dentist teeth orthodontist", { groups: ["dental"] }),
  k("medical", "chiropractic", "Chiropractic", "chiropractor spine", { groups: ["chiropractic"] }),
  k("medical", "physical_therapy", "Physical therapy", "therapist rehab pt", { groups: ["physical_therapy"] }),
  k("medical", "acupuncture", "Acupuncture", "acupuncturist", { groups: ["acupuncture"] }),
  k("wellness", "gym", "Gym or fitness center", "weights workout crossfit health club"),
  k("wellness", "personal_training", "Personal training", "personal trainer coach fitness", { groups: ["personal_training"] }),
  k("wellness", "med_spa", "Med spa", "medical spa botox laser", { groups: ["esthetician", "wellness"] }),
  k("studio", "yoga", "Yoga studio", "hot yoga meditation", { groups: ["yoga"] }),
  k("studio", "pilates", "Pilates or barre studio", "reformer", { groups: ["pilates"] }),
  k("studio", "dance", "Dance studio", "ballet hip hop tap ballroom school", { groups: ["dance"] }),
  k("studio", "martial_arts", "Martial arts studio", "karate jiu jitsu bjj taekwondo judo mma kickboxing dojo belt", { groups: ["martial_arts"] }),
  k("studio", "gymnastics", "Gymnastics or cheer", "tumbling cheerleading", { groups: ["gymnastics"] }),
  k("lessons", "tutoring", "Tutoring", "tutor math reading test prep homework help school", { groups: ["tutor"] }),
  k("lessons", "music_lessons", "Music lessons", "piano guitar violin drums teacher", { groups: ["music_teacher"] }),
  k("lessons", "voice_lessons", "Voice or singing lessons", "vocal coach", { groups: ["voice", "music_teacher"] }),
  k("lessons", "language_lessons", "Language lessons", "spanish english esl french", { groups: ["language", "tutor"] }),
  k("lessons", "art_lessons", "Art lessons", "drawing painting", { groups: ["art"] }),
  k("beauty", "lash_brow", "Lashes and brows", "lash extensions lift eyebrow threading lamination tint", { groups: ["lash_brow"] }),
  k("beauty", "waxing", "Waxing or sugaring", "hair removal brazilian", { groups: ["waxing"] }),
  k("beauty", "spray_tan", "Spray tanning", "tan airbrush", { groups: ["spray_tan"] }),
  k("salon", "hair_salon", "Hair salon", "stylist hairdresser color", { groups: ["hair_stylist"] }),
  k("salon", "barber", "Barber shop", "barbershop beard haircut", { groups: ["barber"] }),
  k("salon", "nail_salon", "Nail salon", "manicure pedicure", { groups: ["nail_tech"] }),
  k("salon", "skin_care", "Skin care or facials", "esthetician facial", { groups: ["esthetician"] }),
  k("salon", "day_spa", "Day spa", "beauty spa"),
  k("services", "cleaning", "House or office cleaning", "maid janitorial cleaner"),
  k("services", "lawn_care", "Lawn care or landscaping", "mowing yard snow"),
  k("services", "handyman", "Handyman, repair or contractor", "plumber electrician hvac painter construction"),
  k("services", "consulting", "Consulting, coaching or agency", "consultant freelancer marketing accountant bookkeeper"),
  k("services", "photography", "Photography", "photographer video wedding"),
  k("restaurant", "restaurant", "Restaurant", "dining diner bar"),
  k("restaurant", "cafe", "Café, bakery or coffee shop", "cafe"),
  k("restaurant", "catering", "Catering or food truck", "caterer"),
  k("retail", "shop", "Store or boutique", "retail shop clothing gifts"),
  k("retail", "online_shop", "Online shop", "ecommerce etsy crafts"),
  k("software", "software", "Software company", "app saas developer"),
  k("other", "other", "Something else", "other business"),
];

export const getBusinessKind = (id: string | null | undefined): BusinessKind | undefined => BUSINESS_KINDS.find((x) => x.id === id);

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** The types with their kinds, only those matching every word of the search ("Something else" always stays, so nobody is stuck). */
export function kindsFor(search: string): Array<{ template: (typeof TEMPLATES)[number]; kinds: BusinessKind[] }> {
  const words = plain(search).split(" ").filter(Boolean);
  return TEMPLATES.map((template) => ({
    template,
    kinds: BUSINESS_KINDS.filter((x) => x.template === template.id && (x.id === "other" || words.every((w) => plain(`${x.name} ${x.words ?? ""} ${template.name}`).includes(w)))),
  })).filter((g) => g.kinds.length);
}
