/**
 * The early list on nosasbusiness.com: business owners who want to hear when No SAS
 * Business opens. Only a name, an email and the kind of business; no health details.
 */

/** The app's own business types, by name (packages/core/src/templates.ts); test/pages.test.ts checks they match. */
export const BUSINESS_TYPES = [
  "Medical or dental practice",
  "Massage therapy",
  "Gym, fitness or wellness",
  "Yoga, dance or martial arts studio",
  "Tutoring and music lessons",
  "Lash, brow and waxing",
  "Salon, spa or barber",
  "Restaurant or café",
  "Retail store",
  "Home or professional services",
  "Software company",
  "Something else",
] as const;

/** The choices before 2026-12-24: still accepted from a page someone had open. */
const OLDER_TYPES = ["Health or medical", "Massage or bodywork", "Wellness or fitness", "Salon or beauty", "Restaurant or food", "Shop or retail", "Services or trades"];

export const LIMITS = { name: 100, email: 254, body: 4000 } as const;

export interface Signup {
  name: string;
  email: string;
  businessType: string;
  joinedAt: string;
}

export type SignupResult = { ok: true; signup: Signup } | { ok: false; error: string } | { ok: "spam" };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Checks a sign-up. `website` is a hidden field only bots fill in. */
export function checkSignup(input: Record<string, unknown>, now: Date): SignupResult {
  if (text(input.website)) return { ok: "spam" };
  const name = text(input.name);
  const email = text(input.email).toLowerCase();
  const businessType = text(input.businessType);
  if (!name) return { ok: false, error: "Enter your name." };
  if (name.length > LIMITS.name) return { ok: false, error: `Keep your name to ${LIMITS.name} characters.` };
  if (!email) return { ok: false, error: "Enter your email address." };
  if (email.length > LIMITS.email || !EMAIL.test(email)) return { ok: false, error: "Enter an email address like name@example.com." };
  if (![...BUSINESS_TYPES, ...OLDER_TYPES].includes(businessType)) return { ok: false, error: "Choose your kind of business." };
  return { ok: true, signup: { name, email, businessType, joinedAt: now.toISOString() } };
}

/** The storage key for a sign-up: one per email, so joining twice doesn't double up. */
export const signupKey = (email: string) => `signup:${email.toLowerCase()}`;
