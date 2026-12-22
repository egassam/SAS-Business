import type { BusinessTemplate } from "./templates.js";

/**
 * Parts of the More menu a business can turn off when it doesn't use them (the ideas list, 2026-12-18: "Hide what a
 * business doesn't use"). They sit beside the tools (modules) on More, Modules. Off only hides the menu items: saved
 * data, emails already set up and links clients already have keep working. Kept as what's OFF, so a part added later
 * shows for everyone.
 */
export const MENU_EXTRA_IDS = ["memberships", "classes", "check_in", "workouts", "intake", "email", "insurance"] as const;
export type MenuExtraId = (typeof MENU_EXTRA_IDS)[number];

export interface MenuExtra {
  id: MenuExtraId;
  name: string;
  summary: string;
  icon: string;
  /** The screen it shows in the More menu. */
  path: string;
}

export const MENU_EXTRAS: MenuExtra[] = [
  { id: "memberships", name: "Memberships", summary: "Gym and studio memberships with dues, freezing and member cards.", icon: "🎟️", path: "/memberships" },
  { id: "classes", name: "Group classes", summary: "A weekly class schedule with booking, waitlists and class packs.", icon: "🧘", path: "/classes" },
  { id: "check_in", name: "Check in members", summary: "Scan a member's card at the front desk and count the visit.", icon: "✅", path: "/check-in" },
  { id: "workouts", name: "Workouts", summary: "QR codes on your machines, members logging sets on their phones, and trainers' clients.", icon: "🏋️", path: "/workouts" },
  { id: "intake", name: "Intake forms", summary: "Health history and consent forms clients fill in before a visit. Only shows where HIPAA applies.", icon: "📋", path: "/intake-settings" },
  { id: "email", name: "Email and reminders", summary: "Your own email for confirmations and reminders. Turning this off hides the settings; emails already set up keep going.", icon: "✉️", path: "/email" },
  { id: "insurance", name: "Insurance billing", summary: "Bill health, auto and workers' comp insurance on paper CMS-1500 claims, and follow what they pay. Only shows where HIPAA applies.", icon: "🧾", path: "/insurance" },
];

export const isMenuExtraId = (v: string): v is MenuExtraId => (MENU_EXTRA_IDS as readonly string[]).includes(v);

/** Business types that often sell memberships or hold classes, so those start on. */
const FITNESS = new Set(["wellness", "other"]);

/** What starts off for a new business of this type. */
export function defaultMenuOff(template: Pick<BusinessTemplate, "id" | "healthcare">): MenuExtraId[] {
  return [...(FITNESS.has(template.id) ? [] : (["memberships", "classes", "check_in", "workouts"] as const)), ...(template.healthcare || template.id === "other" ? [] : (["intake"] as const)), "insurance"];
}

/** Whether a screen is hidden from the menu because its part is off. */
export const hiddenByMenuOff = (path: string, off: readonly string[]): boolean => MENU_EXTRAS.some((e) => e.path === path && off.includes(e.id));
