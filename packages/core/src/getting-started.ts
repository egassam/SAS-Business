import type { ModuleId } from "./modules.js";

/**
 * The Getting started checklist (the ideas list, 2026-12-18): what a new business sets up first. Each step ticks
 * itself off from what's really there; the owner can also mark one "I don't need this".
 */
export const SETUP_STEP_IDS = ["services", "hours", "email", "booking", "cards", "clients", "team"] as const;
export type SetupStepId = (typeof SETUP_STEP_IDS)[number];

export interface SetupStep {
  id: SetupStepId;
  title: string;
  hint: string;
  to: string;
  /** Shown only when one of these tools is on (none: always). */
  modules?: ModuleId[];
}

export const SETUP_STEPS: SetupStep[] = [
  { id: "services", title: "Set your services and prices", hint: "What people can book, how long it takes and what it costs.", to: "/services", modules: ["scheduling", "pos"] },
  { id: "hours", title: "Set your working hours", hint: "So people can only book when you're there.", to: "/availability", modules: ["scheduling"] },
  { id: "email", title: "Connect your email", hint: "Clients are emailed when a visit is booked, moved or cancelled, and reminded before it.", to: "/email", modules: ["scheduling"] },
  { id: "booking", title: "Turn on online booking and share your link", hint: "Put the link on your website, social pages and business cards.", to: "/online-booking", modules: ["scheduling"] },
  { id: "cards", title: "Connect Stripe to take cards", hint: "Your own Stripe account: card payments go straight to you.", to: "/online-gifts", modules: ["pos"] },
  { id: "clients", title: "Bring in your clients", hint: "Import them from your old program or a spreadsheet, or add them one at a time.", to: "/import" },
  { id: "team", title: "Invite your team", hint: "Each person gets their own sign-in. Working alone? You don't need this one.", to: "/team" },
];

export const isSetupStepId = (v: string): v is SetupStepId => (SETUP_STEP_IDS as readonly string[]).includes(v);

/** The steps for a business with these tools on. */
export const setupStepsFor = (modules: readonly string[]): SetupStep[] => SETUP_STEPS.filter((s) => !s.modules || s.modules.some((m) => modules.includes(m)));
