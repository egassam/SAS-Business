import type { ModuleId } from "./modules.js";

/**
 * Business-type templates. A template decides which modules start on and the
 * words the app uses, so a clinic sees "patients" and a salon sees "clients".
 */
export interface Vocabulary {
  customer: string;
  customers: string;
  appointment: string;
  appointments: string;
  staff: string;
}

export interface BusinessTemplate {
  id: string;
  name: string;
  description: string;
  defaultModules: ModuleId[];
  vocabulary: Vocabulary;
  /** Health-care businesses: PHI rules are strictest and MFA is required. */
  healthcare: boolean;
}

const base: Vocabulary = {
  customer: "customer",
  customers: "customers",
  appointment: "appointment",
  appointments: "appointments",
  staff: "staff",
};

export const TEMPLATES: BusinessTemplate[] = [
  {
    id: "medical",
    name: "Medical or dental practice",
    description: "Doctors, dentists, chiropractors, physical therapists and other providers.",
    defaultModules: ["scheduling", "retention", "pos", "accounting", "marketing"],
    vocabulary: { ...base, customer: "patient", customers: "patients", staff: "providers" },
    healthcare: true,
  },
  {
    id: "massage",
    name: "Massage therapy",
    description: "Massage therapists and bodywork practices, solo or with a team.",
    defaultModules: ["scheduling", "retention", "pos", "accounting", "marketing"],
    vocabulary: { ...base, customer: "client", customers: "clients" },
    healthcare: true,
  },
  {
    id: "wellness",
    name: "Gym, fitness or wellness",
    description: "Gyms, personal trainers and med spas.",
    defaultModules: ["scheduling", "retention", "pos", "marketing", "accounting"],
    vocabulary: { ...base, customer: "client", customers: "clients", appointment: "session", appointments: "sessions" },
    healthcare: true,
  },
  {
    id: "studio",
    name: "Yoga, dance or martial arts studio",
    description: "Classes, memberships and levels or belts.",
    defaultModules: ["scheduling", "pos", "retention", "marketing", "accounting"],
    vocabulary: { ...base, customer: "student", customers: "students", appointment: "lesson", appointments: "lessons", staff: "instructors" },
    healthcare: false,
  },
  {
    id: "lessons",
    name: "Tutoring and music lessons",
    description: "One-on-one lessons, with parents and their students.",
    defaultModules: ["scheduling", "pos", "retention", "marketing", "accounting"],
    vocabulary: { ...base, customer: "student", customers: "students", appointment: "lesson", appointments: "lessons", staff: "teachers" },
    healthcare: false,
  },
  {
    id: "beauty",
    name: "Lash, brow and waxing",
    description: "Lashes, brows, waxing and spray tans, with a beauty form and consent.",
    defaultModules: ["scheduling", "pos", "retention", "marketing", "accounting"],
    vocabulary: { ...base, customer: "client", customers: "clients" },
    healthcare: false,
  },
  {
    id: "salon",
    name: "Salon, spa or barber",
    description: "Hair, nails, beauty and grooming.",
    defaultModules: ["scheduling", "pos", "retention", "marketing", "accounting"],
    vocabulary: { ...base, customer: "client", customers: "clients" },
    healthcare: false,
  },
  {
    id: "restaurant",
    name: "Restaurant or café",
    description: "Dine-in, takeout, catering and food trucks.",
    defaultModules: ["pos", "marketing", "retention", "accounting", "scheduling"],
    vocabulary: { ...base, appointment: "reservation", appointments: "reservations" },
    healthcare: false,
  },
  {
    id: "retail",
    name: "Retail store",
    description: "Shops selling products in person or online.",
    defaultModules: ["pos", "marketing", "retention", "accounting"],
    vocabulary: base,
    healthcare: false,
  },
  {
    id: "services",
    name: "Home or professional services",
    description: "Contractors, cleaners, consultants, agencies and freelancers.",
    defaultModules: ["scheduling", "accounting", "marketing", "retention"],
    vocabulary: { ...base, customer: "client", customers: "clients", appointment: "job", appointments: "jobs" },
    healthcare: false,
  },
  {
    id: "software",
    name: "Software company",
    description: "Apps and online software sold by subscription through Stripe.",
    defaultModules: ["software", "accounting", "marketing"],
    vocabulary: base,
    healthcare: false,
  },
  {
    id: "other",
    name: "Other business",
    description: "Start with everything and turn off what you do not need.",
    defaultModules: ["scheduling", "marketing", "pos", "retention", "accounting"],
    vocabulary: base,
    healthcare: false,
  },
];

export function getTemplate(id: string): BusinessTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
