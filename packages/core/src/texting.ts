import { SUBSCRIPTION_PRICES as P } from "./subscription.js";

/**
 * Texting as a paid add-on (owner, 2026-12-24: "I think this should be an add on with a charge"). A business pays
 * once to set up, then each month from the day the phone carriers approve its number. Each month has a number of
 * texts in it; past that, the business chose to pay for each one or to stop until next month.
 */
export type TextingStatus =
  /** The setup charge isn't paid yet. */
  | "unpaid"
  /** Paid; No SAS Business is getting its application ready. */
  | "requested"
  /** With the phone carriers. */
  | "submitted"
  /** Something in the application needs the business's answer. */
  | "needs_info"
  /** Approved: texts go out, and the monthly charge runs. */
  | "on"
  /** The carriers won't approve it: the setup charge went back. */
  | "turned_down"
  /** The business turned it off. */
  | "canceled";

export type OverLimit = "pay" | "stop";

/** Who the texting number is registered to. Never a Social Security number: a sole proprietor needs no tax number. */
export interface TextingApplication {
  legalName: string;
  businessType: "sole" | "company" | "nonprofit";
  /** Employer Identification Number, for a company or nonprofit. */
  ein: string;
  website: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

/** The first thing wrong with an application, in plain words, or null. */
export function applicationProblem(a: TextingApplication): string | null {
  if (a.legalName.trim().length < 2) return "Enter the business's legal name.";
  if (a.businessType === "sole" && a.ein.trim()) return "Leave the tax number out: a sole proprietor doesn't need one. Never enter a Social Security number here.";
  if (a.businessType !== "sole" && !/^\d{2}-\d{7}$/.test(a.ein.trim())) return "Enter the business's EIN, like 12-3456789.";
  if (!/^https?:\/\/[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(a.website.trim())) return "Enter the business's website, starting with https://.";
  if (!a.address1.trim()) return "Enter the street address where the business is.";
  if (!a.city.trim()) return "Enter the city.";
  if (!/^[A-Z]{2}$/.test(a.state.trim())) return "Enter the state as two letters, like KS.";
  if (!/^\d{5}(-\d{4})?$/.test(a.zip.trim())) return "Enter a 5-digit ZIP code.";
  if (!a.firstName.trim() || !a.lastName.trim()) return "Enter the first and last name of a real person to contact.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email.trim())) return "Enter the contact's email address.";
  if (!/^1?[2-9]\d{2}[2-9]\d{6}$/.test(a.phone.replace(/\D/g, ""))) return "Enter the contact's 10-digit phone number.";
  return null;
}

// The characters a plain text can hold; anything else makes the whole text use the shorter kind.
const GSM = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà");
const GSM_TWO = new Set("^{}\\[~]|€");

/** How many texts the phone carriers count this as: 160 characters each, fewer with unusual characters. */
export function textParts(text: string): number {
  let n = 0;
  for (const c of text) {
    if (GSM.has(c)) n += 1;
    else if (GSM_TWO.has(c)) n += 2;
    else return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
  }
  return n <= 160 ? 1 : Math.ceil(n / 153);
}

/** Texts past the ones included in a month. */
export function extraTexts(used: number): number {
  return Math.max(0, used - P.textingIncluded);
}

/** The price in one sentence, for every screen that says it. */
export function textingPriceText(): string {
  const $ = (c: number) => `$${(c / 100).toFixed(2)}`;
  return `${$(P.textingSetupCents)} once to set up, then ${$(P.textingCents)} a month with ${P.textingIncluded} texts. Past ${P.textingIncluded}, you choose: ${P.textingExtraCents} cents a text, or stop until next month.`;
}
