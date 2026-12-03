/**
 * Ads: made in the app, then either posted by the business itself (free) or run as
 * paid ads on Facebook/Instagram or Google. Ads never use client information:
 * no client lists are uploaded to ad platforms, no tracking pixel or tag is put on
 * the app's pages, and ads are aimed by place and age, never by health. Each ad has
 * its own short code in its link, so the app can count the bookings it brings in.
 */
import { businessWords } from "./marketing.js";

export const AD_GOALS = [
  { id: "new-clients", label: "Bring in new clients", hint: "A welcome offer for a first visit.", designKind: "new-client" },
  { id: "fill-openings", label: "Fill open times", hint: "Openings this week, book online.", designKind: "now-booking" },
  { id: "gift-certificates", label: "Sell gift certificates", hint: "Holidays, birthdays and thank-yous.", designKind: "gift-certificates" },
  { id: "special", label: "Promote a special", hint: "A deal for a limited time.", designKind: "special" },
  { id: "awareness", label: "Let people nearby know you", hint: "Who you are and what you do.", designKind: "grand-opening" },
] as const;
export type AdGoal = (typeof AD_GOALS)[number]["id"];
export const AD_GOAL_IDS = AD_GOALS.map((g) => g.id) as AdGoal[];
export const adGoal = (id: string) => AD_GOALS.find((g) => g.id === id) ?? AD_GOALS[0];

export const AD_STATUSES = [
  { id: "draft", label: "Draft" },
  { id: "running", label: "Running" },
  { id: "paused", label: "Paused" },
  { id: "ended", label: "Ended" },
] as const;
export type AdStatus = (typeof AD_STATUSES)[number]["id"];
export const AD_STATUS_IDS = AD_STATUSES.map((s) => s.id) as AdStatus[];

/** Where the money was spent (or "post": posted for free). */
export const AD_PLACES = [
  { id: "meta", label: "Facebook and Instagram" },
  { id: "google", label: "Google" },
  { id: "other", label: "Somewhere else" },
] as const;
export type AdPlace = (typeof AD_PLACES)[number]["id"];
export const AD_PLACE_IDS = AD_PLACES.map((p) => p.id) as AdPlace[];

/**
 * Lengths. "show" is what the platform shows before cutting off with "…" (Meta's
 * guidance); "max" is what the app accepts. Google's limits are hard: longer
 * headlines (30) and descriptions (90) are refused by Google.
 */
export const AD_LIMITS = {
  primaryText: { show: 125, max: 1000 },
  headline: { show: 40, max: 100 },
  description: { show: 30, max: 100 },
  googleHeadline: { max: 30, min: 3, count: 15 },
  googleDescription: { max: 90, min: 2, count: 4 },
  name: 80,
  area: 120,
} as const;

export interface AdCopy {
  /** Facebook and Instagram: the words above the picture, the bold line under it, and the small line under that. */
  primaryText: string;
  headline: string;
  description: string;
  /** Google search ads: 3 to 15 headlines and 2 to 4 descriptions; Google mixes them. */
  googleHeadlines: string[];
  googleDescriptions: string[];
}
export const EMPTY_AD_COPY: AdCopy = { primaryText: "", headline: "", description: "", googleHeadlines: [], googleDescriptions: [] };

/** Wording to start from, in the business's own words. */
export function adIdeas(goal: string, templateId: string, business: string): AdCopy {
  const w = businessWords(templateId);
  const book = w.customer === "guest" ? "Reserve a table online" : "Book online in seconds";
  const T = w.thing.charAt(0).toUpperCase() + w.thing.slice(1);
  const name = business.length <= 30 ? business : `${T} near you`;
  switch (goal) {
    case "fill-openings":
      return {
        primaryText: `Openings this week at ${business}. ${w.benefit} ${book}.`,
        headline: "Open times this week",
        description: "Book online",
        googleHeadlines: [name, "Open Times This Week", `${T} Near You`, "Book Online in Seconds", "Same-Week Openings"].filter(fits30),
        googleDescriptions: [d90(`Openings this week at ${business}. ${w.benefit}`, `Openings this week. ${w.benefit}`), `See open times and book your ${w.appointment} online, any time of day.`].filter(fits90),
      };
    case "gift-certificates":
      return {
        primaryText: `The easiest gift: a ${w.thing} at ${business}. Gift certificates for any amount, printed or emailed in minutes.`,
        headline: "Gift certificates, any amount",
        description: "Printed or emailed",
        googleHeadlines: [name, `${T} Gift Certificates`, "Any Amount, Emailed Today", "The Easiest Gift", "Perfect for Holidays"].filter(fits30),
        googleDescriptions: [d90(`Give a ${w.thing} at ${business}. Gift certificates for any amount.`, `Give a ${w.thing}. Gift certificates for any amount.`), "Printed or emailed in minutes. Perfect for birthdays and holidays."].filter(fits90),
      };
    case "special":
      return {
        primaryText: `This month only: a special price on your ${w.thing} at ${business}. ${w.benefit}`,
        headline: `${T} special this month`,
        description: "Limited time",
        googleHeadlines: [name, `${T} Special This Month`, "Limited-Time Offer", "Book Online Today", `${T} Near You`].filter(fits30),
        googleDescriptions: [d90(`A special price on your ${w.thing} this month at ${business}.`, `A special price on your ${w.thing} this month.`), `${w.benefit} Book online in seconds.`].filter(fits90),
      };
    case "awareness":
      return {
        primaryText: `Meet ${business}. ${w.benefit} We'd love to see you.`,
        headline: business.length <= 40 ? business : `${T} near you`,
        description: "Book online",
        googleHeadlines: [name, `${T} Near You`, "Book Online in Seconds", "Friendly and Local"].filter(fits30),
        googleDescriptions: [d90(`${business}: ${w.benefit}`, w.benefit), `See our services and book your ${w.appointment} online.`].filter(fits90),
      };
    case "new-clients":
    default:
      return {
        primaryText: `New to ${business}? Enjoy a special price on your first ${w.thing}. ${w.benefit}`,
        headline: `Your first ${w.thing}, special price`,
        description: `New ${w.customer}s welcome`,
        googleHeadlines: [name, `First ${T} Special`, `${T} Near You`, `New ${cap(w.customer)}s Welcome`, "Book Online in Seconds"].filter(fits30),
        googleDescriptions: [d90(`A special price on your first ${w.thing} at ${business}.`, `A special price on your first ${w.thing}.`), `${w.benefit} Book online in seconds.`].filter(fits90),
      };
  }
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const fits30 = (s: string) => s.length > 0 && s.length <= 30;
/** The first wording that fits Google's 90 characters (long business names fall back to wording without the name). */
const d90 = (...options: string[]) => options.find(fits90) ?? options[options.length - 1]!.slice(0, 90).trim();
const fits90 = (s: string) => s.length > 0 && s.length <= 90;

/** A problem that stops the ad from being saved, or null. */
export function adCopyProblem(c: AdCopy): string | null {
  if (c.primaryText.length > AD_LIMITS.primaryText.max) return `Keep the main words under ${AD_LIMITS.primaryText.max} characters.`;
  if (c.headline.length > AD_LIMITS.headline.max) return `Keep the headline under ${AD_LIMITS.headline.max} characters.`;
  if (c.description.length > AD_LIMITS.description.max) return `Keep the description under ${AD_LIMITS.description.max} characters.`;
  if (c.googleHeadlines.length > AD_LIMITS.googleHeadline.count) return `Google takes up to ${AD_LIMITS.googleHeadline.count} headlines.`;
  if (c.googleDescriptions.length > AD_LIMITS.googleDescription.count) return `Google takes up to ${AD_LIMITS.googleDescription.count} descriptions.`;
  const long = c.googleHeadlines.findIndex((h) => h.length > AD_LIMITS.googleHeadline.max);
  if (long >= 0) return `Google headline ${long + 1} is ${c.googleHeadlines[long]!.length} characters; Google allows ${AD_LIMITS.googleHeadline.max}.`;
  const longD = c.googleDescriptions.findIndex((d) => d.length > AD_LIMITS.googleDescription.max);
  if (longD >= 0) return `Google description ${longD + 1} is ${c.googleDescriptions[longD]!.length} characters; Google allows ${AD_LIMITS.googleDescription.max}.`;
  return null;
}

export interface AdWarning {
  /** Which words: "facebook" (any Facebook/Instagram field) or "google". */
  where: "facebook" | "google";
  text: string;
}

/** Health words that, after "you"/"your", say or hint that the reader has a condition. */
const CONDITION =
  "pain|aches?|sore|stiff|tension|stress(?:ed)?|anxi(?:ety|ous)|depress(?:ed|ion)|injur(?:y|ies|ed)|arthritis|sciatica|fibromyalgia|migraines?|headaches?|insomnia|sleep problems|can't sleep|overweight|weight|obes(?:e|ity)|diabet(?:es|ic)|pregnan(?:t|cy)|condition|illness|disease|disorder|diagnos(?:is|ed)|chronic|plantar|tmj|carpal tunnel|back problems?|neck problems?|acne|hair loss|balding";
const PERSONAL = new RegExp(
  `\\b(?:are you|do you (?:have|suffer|struggle|live with|deal with)|suffering from|struggling with|tired of your|your)\\b[^.!?]{0,30}?\\b(?:${CONDITION})\\b`,
  "i",
);
const CLAIM = /\b(?:cures?|cured|guarantee[ds]?|100% effective|heal(?:s|ed)? (?:your|any|all)|miracle|permanent(?:ly)? (?:fix|relief)|no more pain)\b/i;
const TESTIMONIAL = /["“][^"”]{8,}["”]\s*[-–—]\s*[A-Z][a-z]+/;
const SHOUT = /\b[A-Z]{4,}\b/;

/**
 * Checks the ad platforms' rules and the business's privacy duties. These are
 * warnings to fix before posting, not hard stops: the business has the final say.
 */
export function adWarnings(c: AdCopy): AdWarning[] {
  const out: AdWarning[] = [];
  const fb = [c.primaryText, c.headline, c.description].join("\n");
  const g = [...c.googleHeadlines, ...c.googleDescriptions].join("\n");
  for (const [where, text] of [["facebook", fb], ["google", g]] as const) {
    if (!text.trim()) continue;
    if (PERSONAL.test(text)) {
      out.push({
        where,
        text:
          where === "facebook"
            ? `Facebook and Instagram don't allow ads that say or hint that the reader has a health condition ("your back pain", "Are you stressed?"). Say what you offer instead: "Massage for back pain relief".`
            : `Google limits ads that assume the reader has a health condition. Say what you offer instead: "Massage for back pain relief".`,
      });
    }
    if (CLAIM.test(text)) out.push({ where, text: "Avoid promising cures or guaranteed results. Ad platforms and the FTC treat health claims strictly; describe what you do and how it can help." });
    if (TESTIMONIAL.test(text)) out.push({ where, text: "Quote a client by name, or show their photo, only with their written permission (HIPAA). Without it, leave names out." });
  }
  if (c.googleHeadlines.some((h) => h.includes("!"))) out.push({ where: "google", text: "Google doesn't allow exclamation marks in headlines." });
  if ([...c.googleHeadlines, ...c.googleDescriptions].some((t) => SHOUT.test(t.replace(/\bHVAC\b/g, "")))) {
    out.push({ where: "google", text: "Google doesn't allow words in all capitals for emphasis (like FREE). Capitalize only the first letter." });
  }
  if (/!{2,}/.test(fb + g)) out.push({ where: /!{2,}/.test(fb) ? "facebook" : "google", text: "Use one exclamation mark at most; ad platforms reject repeated ones." });
  const gh = c.googleHeadlines.filter((h) => h.trim()).length;
  const gd = c.googleDescriptions.filter((d) => d.trim()).length;
  if ((gh || gd) && (gh < AD_LIMITS.googleHeadline.min || gd < AD_LIMITS.googleDescription.min)) {
    out.push({ where: "google", text: `Google needs at least ${AD_LIMITS.googleHeadline.min} headlines and ${AD_LIMITS.googleDescription.min} descriptions.` });
  }
  return out;
}

/** "fb-new-clients-k3x9": lowercase letters, digits and dashes. */
export const AD_CODE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export function adCodeBase(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30)
      .replace(/-+$/, "") || "ad"
  );
}

/** The ad's link: the booking page (or business page) with the ad's code. */
export function adLink(origin: string, path: string, code: string): string {
  return `${origin.replace(/\/+$/, "")}${path}?ad=${encodeURIComponent(code)}`;
}

export interface AdTotals {
  spendCents: number;
  impressions: number;
  clicks: number;
  bookings: number;
  newClients: number;
  /** What those bookings' checkouts came to (before tips). */
  salesCents: number;
}

export interface AdNumbers extends AdTotals {
  costPerClickCents: number | null;
  costPerBookingCents: number | null;
  costPerNewClientCents: number | null;
  /** Sales for each dollar spent (2 = $2 back for $1), or null with no spend. */
  returnPerDollar: number | null;
}

export function adNumbers(t: AdTotals): AdNumbers {
  const per = (n: number) => (n > 0 && t.spendCents > 0 ? Math.round(t.spendCents / n) : null);
  return {
    ...t,
    costPerClickCents: per(t.clicks),
    costPerBookingCents: per(t.bookings),
    costPerNewClientCents: per(t.newClients),
    returnPerDollar: t.spendCents > 0 ? Math.round((t.salesCents / t.spendCents) * 100) / 100 : null,
  };
}

/** Days from start to end, both counted; total budget for a daily budget. */
export function adBudget(dailyCents: number, start: string | null, end: string | null): { days: number | null; totalCents: number | null } {
  if (!start || !end || end < start) return { days: null, totalCents: null };
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return { days, totalCents: dailyCents * days };
}

/** The privacy rules for paid ads, shown wherever an ad is run. */
export const PAID_AD_RULES = [
  "Aim ads by place (your town or a few miles around you) and age only. Don't pick health interests or conditions.",
  "Never upload your client list (Custom Audiences, Customer Match, lookalikes from clients). Client names, emails and phone numbers are health information here.",
  "Don't add a Facebook pixel, Google tag or any other tracking code to your booking page. The app counts bookings from each ad itself, with the code in its link.",
  "Don't show a client's photo, name or words without their written permission.",
] as const;
